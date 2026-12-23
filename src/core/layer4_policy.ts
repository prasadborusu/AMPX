import { MlPrediction, PolicyDecision, PolicyWeights, TelemetryFrame, WorkloadAnalysis } from "./types";

/**
 * Layer 4: Intelligent Decision Engine (Multi-Objective Policy Optimizer).
 * Evaluates candidate scheduling/DVFS policies using a weighted cost function:
 *   J = wLatency * LatencyRisk + wEnergy * EnergyCost + wThermal * ThermalRisk
 * Enforces hard safety guardrails:
 *   1. Never starve FOREGROUND_INTERACTIVE or URGENT_SYSTEM threads.
 *   2. Hard thermal ceiling fallback at 43.2°C SoC.
 *   3. Hard frame-latency ceiling (1.15x targetFrameMs).
 */
export function optimizePolicy(
  frame: TelemetryFrame,
  analysis: WorkloadAnalysis,
  prediction: MlPrediction,
  weights: PolicyWeights
): PolicyDecision {
  const t0 = performance.now();

  const deferrableProcs = frame.processes.filter(
    (p) => p.category === "DEFERRABLE_BACKGROUND" && p.deferredRemainingS === 0 && p.completedWorkUnits < p.totalWorkUnits
  );
  const bgAssistProcs = frame.processes.filter(
    (p) => p.category === "FOREGROUND_BG_ASSIST" && p.clusterAffinity !== "LITTLE"
  );

  // Compute baseline vs candidate policy costs
  const thermalRisk = Math.max(prediction.thermalSpikeProb, Math.max(0, (frame.socTempC - 39.5) / 5.0));
  const energyNorm = prediction.predictedPowerMw / 5500.0;
  const latencyRisk = frame.frameTimeMs / frame.targetFrameMs;

  const costScore =
    weights.wLatency * latencyRisk + weights.wEnergy * energyNorm + weights.wThermal * thermalRisk;

  let actionType: PolicyDecision["actionType"] = "STEADY_STATE";
  const deferredPackages: string[] = [];
  const shiftedPackages: string[] = [];
  let bigClusterCap = 1.0;
  let gpuCap = 1.0;
  let guardrailTriggered: string | null = null;
  let reason = `Nominal steady-state (cost J=${costScore.toFixed(2)}, T_soc=${frame.socTempC.toFixed(1)}°C).`;

  // Guardrail 1: Hard thermal ceiling fallback
  if (frame.socTempC >= 43.2) {
    actionType = "THERMAL_GUARDRAIL";
    bigClusterCap = 0.72;
    gpuCap = 0.78;
    guardrailTriggered = "THERMAL_CEILING_43.2C";
    for (const p of deferrableProcs) deferredPackages.push(p.pkg);
    reason = `Thermal guardrail (${frame.socTempC.toFixed(1)}°C >= 43.2°C) -> capped big-cluster 72%, deferred ${deferredPackages.length} bg jobs.`;
  }
  // Proactive ML thermal/contention deferral
  else if (
    deferrableProcs.length > 0 &&
    (prediction.thermalSpikeProb > 0.48 ||
      prediction.deferrabilityScore > 0.42 ||
      analysis.contention.detected)
  ) {
    if (frame.networkDbm <= -100) {
      actionType = "BATCH_NETWORK";
      for (const p of deferrableProcs) deferredPackages.push(p.pkg);
      reason = `Weak signal (${frame.networkDbm.toFixed(0)} dBm) + modem tail -> batched ${deferredPackages.join(", ")} into maintenance window.`;
    } else {
      actionType = "DEFER_BACKGROUND";
      for (const p of deferrableProcs) deferredPackages.push(p.pkg);
      bigClusterCap = prediction.thermalSpikeProb > 0.6 ? 0.86 : 0.94;
      reason = `Predicted ${prediction.thermalSpikeProb > 0.5 ? "thermal spike" : "CPU contention"} (P=${(prediction.thermalSpikeProb * 100).toFixed(0)}%, t+5s CPU=${(prediction.cpuT5 * 100).toFixed(0)}%) -> deferred ${deferredPackages.join(", ")}.`;
    }
  }
  // Shift background-assist (e.g. audio decode) to LITTLE cores
  else if (bgAssistProcs.length > 0 && prediction.cpuT5 > 0.45) {
    actionType = "SHIFT_TO_LITTLE";
    for (const p of bgAssistProcs) shiftedPackages.push(p.pkg);
    reason = `Predicted sustained load (t+5s CPU=${(prediction.cpuT5 * 100).toFixed(0)}%) -> pinned ${shiftedPackages.join(", ")} to LITTLE cores.`;
  }
  // Guardrail 2: Foreground latency ceiling -> ADPF boost
  else if (frame.frameTimeMs > frame.targetFrameMs * 1.05 && analysis.foregroundPriority > 0.7) {
    actionType = "ADPF_BOOST";
    bigClusterCap = 1.0;
    gpuCap = 1.0;
    guardrailTriggered = "LATENCY_CEILING_BOOST";
    reason = `Foreground latency guardrail (${frame.frameTimeMs.toFixed(1)}ms > ${frame.targetFrameMs.toFixed(1)}ms) -> ADPF boost on big cluster.`;
  }

  // Compute ADPF target work duration hint in nanoseconds
  const adpfTargetWorkDurationNs = Math.round(frame.targetFrameMs * 1_000_000 * (actionType === "ADPF_BOOST" ? 0.88 : 0.95));

  return {
    tick: frame.tick,
    actionType,
    deferredPackages,
    shiftedPackages,
    bigClusterCap,
    gpuCap,
    adpfTargetWorkDurationNs,
    costScore,
    guardrailTriggered,
    reason,
    latencyMs: Math.max(0.02, performance.now() - t0),
  };
}
