import { createInitialPhysicsState, stepTelemetryEngine, TelemetryPhysicsState } from "./layer1_telemetry";
import { analyzeWorkload } from "./layer2_workload";
import { OnDeviceMlPredictor } from "./layer3_ml_predictor";
import { optimizePolicy } from "./layer4_policy";
import { coordinateAndroidResources } from "./layer5_coordinator";
import { OnlineFeedbackEngine } from "./layer6_feedback";
import { createInitialProcesses, SeededRng } from "./scenarios";
import {
  BenchmarkComparison,
  ModeMetricsSummary,
  PolicyDecision,
  ScenarioConfig,
  SimulationStepResult,
  TelemetryFrame,
} from "./types";

export class AmpxEngineRunner {
  private scenario: ScenarioConfig;
  private mode: "BASELINE" | "AMPX";
  private rng: SeededRng;
  private physics: TelemetryPhysicsState;
  private predictor: OnDeviceMlPredictor;
  private feedback: OnlineFeedbackEngine;
  private lastBigCap = 1.0;
  private lastGpuCap = 1.0;
  private lastCoordination: ReturnType<typeof coordinateAndroidResources> | null = null;

  constructor(scenario: ScenarioConfig, mode: "BASELINE" | "AMPX") {
    this.scenario = scenario;
    this.mode = mode;
    this.rng = new SeededRng(scenario.seed);
    this.physics = createInitialPhysicsState(createInitialProcesses(scenario.id));
    this.predictor = new OnDeviceMlPredictor();
    this.feedback = new OnlineFeedbackEngine();
  }

  step(): SimulationStepResult {
    // Layer 1: Telemetry collection
    const l1Start = performance.now();
    const { nextState, frame } = stepTelemetryEngine(
      this.physics,
      this.scenario,
      this.rng,
      this.mode === "AMPX" ? this.lastCoordination : null,
      this.mode === "AMPX" ? this.lastBigCap : 1.0,
      this.mode === "AMPX" ? this.lastGpuCap : 1.0,
      this.mode
    );
    this.physics = nextState;
    const l1Ms = Math.max(0.03, performance.now() - l1Start);

    // Layer 2: Workload classification & contention detection
    const analysis = analyzeWorkload(frame);

    // Layer 3: On-device ML prediction (always computed so we can inspect/compare)
    const prediction = this.predictor.predict(frame, analysis, this.mode === "AMPX" ? this.feedback.getBiasCorrection() : 0);

    // Layer 4: Intelligent policy decision
    let decision: PolicyDecision;
    if (this.mode === "AMPX") {
      decision = optimizePolicy(frame, analysis, prediction, this.feedback.getWeights());
    } else {
      decision = {
        tick: frame.tick,
        actionType: frame.thermalThrottling ? "THERMAL_GUARDRAIL" : "STEADY_STATE",
        deferredPackages: [],
        shiftedPackages: [],
        bigClusterCap: 1.0,
        gpuCap: 1.0,
        adpfTargetWorkDurationNs: Math.round(frame.targetFrameMs * 1_000_000),
        costScore: 0,
        guardrailTriggered: frame.thermalThrottling ? "REACTIVE_KERNEL_THERMAL" : null,
        reason: frame.thermalThrottling
          ? "Reactive Android thermald throttling active (>43.5°C)"
          : "Baseline reactive DVFS + uncoordinated background scheduling",
        latencyMs: 0.01,
      };
    }

    // Layer 5: Resource coordination (ADPF / JobScheduler / Cluster affinity)
    const coordination = coordinateAndroidResources(frame, decision);
    this.lastBigCap = decision.bigClusterCap;
    this.lastGpuCap = decision.gpuCap;
    this.lastCoordination = coordination;

    // Layer 6: Feedback & online learning loop
    const feedback = this.feedback.update(frame, prediction);

    return {
      telemetry: frame,
      analysis,
      prediction,
      decision,
      coordination,
      feedback,
      layerLatenciesMs: [
        l1Ms,
        analysis.latencyMs,
        prediction.inferenceLatencyMs,
        decision.latencyMs,
        coordination.latencyMs,
        feedback.latencyMs,
      ],
    };
  }

  /**
   * Runs Layers 2-6 on a real-time external OS telemetry frame (from os_telemetry_bridge.mjs).
   */
  stepFromExternalFrame(frame: TelemetryFrame): SimulationStepResult {
    const l1Ms = 0.25;
    const analysis = analyzeWorkload(frame);
    const prediction = this.predictor.predict(frame, analysis, this.feedback.getBiasCorrection());
    const decision = optimizePolicy(frame, analysis, prediction, this.feedback.getWeights());
    const coordination = coordinateAndroidResources(frame, decision);
    const feedback = this.feedback.update(frame, prediction);

    return {
      telemetry: frame,
      analysis,
      prediction,
      decision,
      coordination,
      feedback,
      layerLatenciesMs: [
        l1Ms,
        analysis.latencyMs,
        prediction.inferenceLatencyMs,
        decision.latencyMs,
        coordination.latencyMs,
        feedback.latencyMs,
      ],
    };
  }
}

function percentile(sorted: number[], p: number): number {
  if (sorted.length === 0) return 0;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return sorted[idx];
}

function summarizeTrace(mode: "BASELINE" | "AMPX", trace: SimulationStepResult[]): ModeMetricsSummary {
  const last = trace[trace.length - 1];
  const frameTimes = trace.map((s) => s.telemetry.frameTimeMs).sort((a, b) => a - b);
  const droppedCount = trace.filter((s) => s.telemetry.frameDropped).length;
  const throttleSeconds = trace.filter((s) => s.telemetry.thermalThrottling).length;
  const peakSocTempC = Math.max(...trace.map((s) => s.telemetry.socTempC));
  const avgPowerMw = trace.reduce((acc, s) => acc + s.telemetry.powerMw, 0) / trace.length;

  const bgProcs = last.telemetry.processes.filter((p) => p.category === "DEFERRABLE_BACKGROUND");
  const totalBgUnitsCompleted = bgProcs.reduce((acc, p) => acc + p.completedWorkUnits, 0);
  const totalBgUnitsScheduled = bgProcs.reduce((acc, p) => acc + p.totalWorkUnits, 0);
  const bgCompletionRatePct =
    totalBgUnitsScheduled > 0 ? (totalBgUnitsCompleted / totalBgUnitsScheduled) * 100 : 100;

  return {
    mode,
    totalEnergyMwh: last.telemetry.energyCumulativeMwh,
    avgPowerMw,
    frameLatencyP50Ms: percentile(frameTimes, 50),
    frameLatencyP95Ms: percentile(frameTimes, 95),
    frameLatencyP99Ms: percentile(frameTimes, 99),
    frameDropRatePct: (droppedCount / trace.length) * 100,
    peakSocTempC,
    thermalThrottleSeconds: throttleSeconds,
    bgCompletionRatePct,
    totalBgUnitsCompleted,
    totalBgUnitsScheduled,
  };
}

/**
 * Runs an identical seeded workload trace under Baseline (reactive Android) vs AMPX (6-layer predictive).
 */
export function runAbBenchmark(scenario: ScenarioConfig): BenchmarkComparison {
  const baselineRunner = new AmpxEngineRunner(scenario, "BASELINE");
  const ampxRunner = new AmpxEngineRunner(scenario, "AMPX");

  const baselineTrace: SimulationStepResult[] = [];
  const ampxTrace: SimulationStepResult[] = [];

  for (let i = 0; i < scenario.durationS; i++) {
    baselineTrace.push(baselineRunner.step());
    ampxTrace.push(ampxRunner.step());
  }

  const baseline = summarizeTrace("BASELINE", baselineTrace);
  const ampx = summarizeTrace("AMPX", ampxTrace);
  const energySavedMwh = baseline.totalEnergyMwh - ampx.totalEnergyMwh;
  const energySavedPct = baseline.totalEnergyMwh > 0 ? (energySavedMwh / baseline.totalEnergyMwh) * 100 : 0;

  return {
    scenario,
    timestampIso: new Date().toISOString(),
    baseline,
    ampx,
    energySavedMwh,
    energySavedPct,
    p95LatencyDeltaMs: ampx.frameLatencyP95Ms - baseline.frameLatencyP95Ms,
    peakTempDeltaC: ampx.peakSocTempC - baseline.peakSocTempC,
    throttleTimeSavedS: baseline.thermalThrottleSeconds - ampx.thermalThrottleSeconds,
    baselineTrace,
    ampxTrace,
  };
}
