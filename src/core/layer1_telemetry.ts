import { SeededRng } from "./scenarios";
import { AdpfAction, ProcessWorkload, ScenarioConfig, TelemetryFrame } from "./types";

const AMBIENT_TEMP_C = 26.0;
const THERMAL_THROTTLE_SOC_C = 43.5;

export interface TelemetryPhysicsState {
  tick: number;
  socTempC: number;
  skinTempC: number;
  energyCumulativeMwh: number;
  lmkKills: number;
  processes: ProcessWorkload[];
}

export function createInitialPhysicsState(processes: ProcessWorkload[]): TelemetryPhysicsState {
  return {
    tick: 0,
    socTempC: 33.8,
    skinTempC: 31.2,
    energyCumulativeMwh: 0,
    lmkKills: 0,
    processes: processes.map((p) => ({ ...p })),
  };
}

/**
 * Layer 1: System Data Collection & SoC Physics Telemetry Engine.
 * Simulates noisy big.LITTLE CPU clusters, GPU load, RAM/LMK pressure,
 * DVFS power draw, RC thermal dynamics, and frame latency.
 */
export function stepTelemetryEngine(
  state: TelemetryPhysicsState,
  scenario: ScenarioConfig,
  rng: SeededRng,
  coordination: AdpfAction | null,
  bigClusterCap: number,
  gpuCap: number,
  mode: "BASELINE" | "AMPX"
): { nextState: TelemetryPhysicsState; frame: TelemetryFrame } {
  const t = state.tick;
  const processes = state.processes.map((p) => ({ ...p }));

  // Update periodic background burst schedules & deferrals
  let bigDemand = 0;
  let littleDemand = 0;
  let gpuDemand = 0;
  let totalRamMb = 1400; // OS kernel + framework base
  let totalNetKbps = 0;

  for (const proc of processes) {
    // Decrement deferral timer if deferred by Layer 5
    if (proc.deferredRemainingS > 0) {
      proc.deferredRemainingS = Math.max(0, proc.deferredRemainingS - 1);
    }

    // Apply Layer 5 cluster affinity & JobScheduler deferral
    if (coordination) {
      const aff = coordination.affinityAssignments.find((a) => a.pkg === proc.pkg);
      if (aff) proc.clusterAffinity = aff.cluster;

      const def = coordination.jobSchedulerDeferrals.find((d) => d.pkg === proc.pkg);
      if (def && def.deferSeconds > 0 && proc.deferredRemainingS === 0) {
        proc.deferredRemainingS = def.deferSeconds;
        proc.standbyBucket = def.bucket;
      }
    }

    // Time-varying realistic workload demand
    let activeCpu = proc.cpuDemand;
    let activeGpu = proc.gpuDemand;

    if (proc.category === "FOREGROUND_INTERACTIVE") {
      const wave = 1.0 + 0.16 * Math.sin(t / 9.5) + 0.08 * Math.sin(t / 3.3);
      activeCpu = Math.min(0.95, proc.cpuDemand * wave + rng.normal(0, 0.025));
      activeGpu = Math.min(0.96, proc.gpuDemand * (1.0 + 0.14 * Math.cos(t / 8.0)) + rng.normal(0, 0.022));
      proc.completedWorkUnits = Math.min(proc.totalWorkUnits, proc.completedWorkUnits + 1);
    } else if (proc.category === "DEFERRABLE_BACKGROUND") {
      const burstWindow = scenario.id === "idle_overnight_drain" ? (t % 55 < 12) : (t % 40 < 15);
      const hasRemainingWork = proc.completedWorkUnits < proc.totalWorkUnits;

      // Ensure deferred jobs catch up cleanly in cool/maintenance windows
      const isCoolingMaintenance = mode === "AMPX" && state.socTempC < 41.2 && proc.deferredRemainingS === 0;
      const shouldRun =
        hasRemainingWork &&
        proc.deferredRemainingS === 0 &&
        (burstWindow || isCoolingMaintenance || (mode === "AMPX" && t > scenario.durationS - 35));

      if (shouldRun) {
        activeCpu = proc.cpuDemand * (0.95 + 0.2 * rng.next());
        proc.completedWorkUnits = Math.min(proc.totalWorkUnits, proc.completedWorkUnits + 1);
      } else {
        activeCpu = 0.005;
      }
      activeGpu = 0;
    } else {
      activeCpu = Math.max(0.01, proc.cpuDemand + rng.normal(0, 0.012));
    }

    totalRamMb += proc.ramMb * (proc.deferredRemainingS > 0 ? 0.65 : 1.0);
    totalNetKbps += proc.deferredRemainingS > 0 ? 0 : proc.networkKbps;

    // Route CPU demand to big vs LITTLE clusters
    if (proc.clusterAffinity === "BIG") {
      bigDemand += activeCpu * 0.85;
      littleDemand += activeCpu * 0.15;
    } else if (proc.clusterAffinity === "MID") {
      bigDemand += activeCpu * 0.55;
      littleDemand += activeCpu * 0.45;
    } else if (proc.clusterAffinity === "LITTLE") {
      bigDemand += activeCpu * 0.10;
      littleDemand += activeCpu * 0.90;
    } else {
      // Standard Android EAS/CFS default places bursty threads on big cores
      bigDemand += activeCpu * 0.72;
      littleDemand += activeCpu * 0.28;
    }

    gpuDemand += activeGpu;
  }

  // Baseline reactive thermal throttling when SoC exceeds 43.5C
  const isThrottling = state.socTempC >= THERMAL_THROTTLE_SOC_C;
  const reactiveThrottleFactor = isThrottling
    ? Math.max(0.58, 1.0 - (state.socTempC - THERMAL_THROTTLE_SOC_C) * 0.12)
    : 1.0;

  const effectiveBigCap = Math.min(bigClusterCap, reactiveThrottleFactor);
  const effectiveGpuCap = Math.min(gpuCap, reactiveThrottleFactor);

  const cpuBig = clamp(bigDemand, 0.02, 0.99);
  const cpuLittle = clamp(littleDemand, 0.03, 0.99);
  const gpuLoad = clamp(gpuDemand, 0.01, 0.99);

  // Per-core noisy distribution (4 LITTLE + 4 BIG)
  const cpuPerCore: number[] = [];
  for (let i = 0; i < 4; i++) {
    cpuPerCore.push(clamp(cpuLittle + rng.normal(0, 0.045), 0.01, 0.99));
  }
  for (let i = 0; i < 4; i++) {
    cpuPerCore.push(clamp(cpuBig + rng.normal(0, 0.05), 0.01, 0.99));
  }

  // RAM / LMK pressure (8192 MB device)
  const ramPressure = clamp(totalRamMb / 7600 + rng.normal(0, 0.015), 0.12, 0.98);
  const lmkKills = ramPressure > 0.88 && rng.next() > 0.75 ? state.lmkKills + 1 : state.lmkKills;

  // Weak cellular signal simulation for nav_music_weak_signal
  const networkDbm =
    scenario.id === "nav_music_weak_signal"
      ? -108.0 + 5.0 * Math.sin(t / 24.0) + rng.normal(0, 2.5)
      : -84.0 + rng.normal(0, 2.0);

  // DVFS + Static leakage power model (mW)
  const cappedBig = Math.min(cpuBig, effectiveBigCap);
  const cappedGpu = Math.min(gpuLoad, effectiveGpuCap);
  const modemPower = (totalNetKbps > 50 ? 180 : 30) + Math.max(0, (-networkDbm - 90) * 16.5);
  const staticLeakage = 120 + Math.max(0, state.socTempC - 30) * 19.5;
  const powerMw = clamp(
    240 +
      2150 * Math.pow(cappedBig, 1.58) +
      620 * Math.pow(cpuLittle, 1.18) +
      1880 * Math.pow(cappedGpu, 1.5) +
      modemPower +
      staticLeakage +
      rng.normal(0, 32),
    160,
    7200
  );

  // Thermal RC update (1s step): 0.004 C/mW steady-state thermal resistance
  const heatIn = powerMw * 0.00024;
  const coolingSoc = (state.socTempC - AMBIENT_TEMP_C) * 0.06;
  const nextSocTemp = clamp(state.socTempC + heatIn - coolingSoc, 25.0, 54.0);
  const nextSkinTemp = clamp(
    state.skinTempC + 0.042 * (nextSocTemp - state.skinTempC) - 0.016 * (state.skinTempC - AMBIENT_TEMP_C),
    24.0,
    47.0
  );

  // Frame latency model: contention + thermal throttling + big-core starvation
  const contentionPenalty = processes.some(
    (p) => p.category === "DEFERRABLE_BACKGROUND" && p.deferredRemainingS === 0 && p.cpuDemand > 0.12
  )
    ? 2.8 * (cpuBig > 0.65 ? 1.45 : 0.7)
    : 0;
  const throttlePenalty = isThrottling ? (state.socTempC - THERMAL_THROTTLE_SOC_C) * 3.1 : 0;
  const capPenalty = cpuBig > effectiveBigCap ? (cpuBig - effectiveBigCap) * 14.0 : 0;
  const gpuCapPenalty = gpuLoad > effectiveGpuCap ? (gpuLoad - effectiveGpuCap) * 11.5 : 0;

  const baseFrameMs = scenario.targetFrameMs * 0.76;
  const frameTimeMs = clamp(
    baseFrameMs + contentionPenalty + throttlePenalty + capPenalty + gpuCapPenalty + Math.abs(rng.normal(0, 1.15)),
    4.5,
    68.0
  );
  const frameDropped = frameTimeMs > scenario.targetFrameMs * 1.15;

  const nextEnergyMwh = state.energyCumulativeMwh + powerMw / 3600.0;

  const frame: TelemetryFrame = {
    tick: t,
    cpuBig,
    cpuLittle,
    cpuPerCore,
    gpuLoad,
    ramPressure,
    lmkKills,
    powerMw,
    batteryCurrentMa: powerMw / 3.85,
    energyCumulativeMwh: nextEnergyMwh,
    socTempC: nextSocTemp,
    skinTempC: nextSkinTemp,
    networkDbm,
    frameTimeMs,
    targetFrameMs: scenario.targetFrameMs,
    frameDropped,
    thermalThrottling: isThrottling,
    foregroundApp: scenario.foregroundApp,
    processes,
  };

  return {
    nextState: {
      tick: t + 1,
      socTempC: nextSocTemp,
      skinTempC: nextSkinTemp,
      energyCumulativeMwh: nextEnergyMwh,
      lmkKills,
      processes,
    },
    frame,
  };
}

/**
 * Parses a Perfetto-style JSON trace array into TelemetryFrame[] for replay/analysis.
 */
export function parsePerfettoJsonTrace(rawJson: string): TelemetryFrame[] {
  const parsed = JSON.parse(rawJson);
  const events: Array<Record<string, unknown>> = Array.isArray(parsed)
    ? parsed
    : Array.isArray(parsed?.traceEvents)
      ? parsed.traceEvents
      : [];

  return events.slice(0, 300).map((ev, idx) => {
    const cpuBig = clamp(Number(ev.big_load ?? ev.cpuBig ?? 0.45), 0.01, 0.99);
    const cpuLittle = clamp(Number(ev.little_load ?? ev.cpuLittle ?? 0.35), 0.01, 0.99);
    const gpuLoad = clamp(Number(ev.gpu_load ?? ev.gpuLoad ?? 0.4), 0.01, 0.99);
    const socTempC = clamp(Number(ev.soc_temp ?? ev.socTempC ?? 36.5), 25, 54);
    const powerMw = clamp(Number(ev.power_mw ?? ev.powerMw ?? 1800), 150, 7200);
    return {
      tick: Number(ev.t ?? idx),
      cpuBig,
      cpuLittle,
      cpuPerCore: [cpuLittle, cpuLittle, cpuLittle, cpuLittle, cpuBig, cpuBig, cpuBig, cpuBig],
      gpuLoad,
      ramPressure: clamp(Number(ev.ram_pressure ?? 0.45), 0.1, 0.98),
      lmkKills: 0,
      powerMw,
      batteryCurrentMa: powerMw / 3.85,
      energyCumulativeMwh: (idx + 1) * (powerMw / 3600),
      socTempC,
      skinTempC: clamp(Number(ev.skin_temp ?? socTempC - 2.5), 24, 48),
      networkDbm: Number(ev.network_dbm ?? -86),
      frameTimeMs: 14.2,
      targetFrameMs: 16.67,
      frameDropped: false,
      thermalThrottling: socTempC >= THERMAL_THROTTLE_SOC_C,
      foregroundApp: String(ev.scenario ?? "perfetto.imported.trace"),
      processes: [],
    };
  });
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
