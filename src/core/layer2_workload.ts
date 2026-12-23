import { ContentionEvent, TelemetryFrame, WorkloadAnalysis, WorkloadCategory } from "./types";

/**
 * Layer 2: Workload Analysis (Classifier & Contention Detector).
 * Categorizes active processes into 4 Android scheduling classes and detects
 * multi-resource contention (thermal, background I/O, modem tail, memory pressure).
 */
export function analyzeWorkload(frame: TelemetryFrame): WorkloadAnalysis {
  const t0 = performance.now();

  const countsByCategory: Record<WorkloadCategory, number> = {
    FOREGROUND_INTERACTIVE: 0,
    FOREGROUND_BG_ASSIST: 0,
    URGENT_SYSTEM: 0,
    DEFERRABLE_BACKGROUND: 0,
  };

  let activeBgCount = 0;
  let activeFgDemand = 0;
  const offendingPackages: string[] = [];

  for (const proc of frame.processes) {
    countsByCategory[proc.category]++;
    if (proc.category === "FOREGROUND_INTERACTIVE" || proc.category === "FOREGROUND_BG_ASSIST") {
      activeFgDemand += proc.cpuDemand + proc.gpuDemand * 0.6;
    }
    if (proc.category === "DEFERRABLE_BACKGROUND" && proc.deferredRemainingS === 0 && proc.completedWorkUnits < proc.totalWorkUnits) {
      activeBgCount++;
      offendingPackages.push(proc.pkg);
    }
  }

  const foregroundPriority = Math.min(1.0, activeFgDemand > 0.4 ? 0.95 : activeFgDemand > 0.1 ? 0.75 : 0.15);

  // Contention detection rules
  let contention: ContentionEvent = {
    detected: false,
    severity: 0,
    type: "NONE",
    summary: "Nominal isolation; no cross-workload contention.",
    offendingPackages: [],
  };

  if (frame.socTempC >= 41.0 && activeBgCount > 0 && frame.cpuBig > 0.55) {
    const severity = Math.min(1, 0.45 + (frame.socTempC - 41.0) * 0.14 + activeBgCount * 0.12);
    contention = {
      detected: true,
      severity,
      type: "THERMAL_CPU_CONTENTION",
      summary: `Thermal+CPU contention: ${offendingPackages.join(", ")} competing with ${frame.foregroundApp} at ${frame.socTempC.toFixed(1)}°C`,
      offendingPackages,
    };
  } else if (frame.networkDbm <= -100 && activeBgCount > 0) {
    contention = {
      detected: true,
      severity: 0.72,
      type: "MODEM_THERMAL_CONTENTION",
      summary: `Weak-signal modem tail (${frame.networkDbm.toFixed(0)} dBm) amplified by background sync`,
      offendingPackages,
    };
  } else if (frame.ramPressure >= 0.80) {
    contention = {
      detected: true,
      severity: 0.78,
      type: "MEMORY_PRESSURE",
      summary: `High LMK/RAM pressure (${(frame.ramPressure * 100).toFixed(0)}%) risking foreground zRAM thrash`,
      offendingPackages,
    };
  } else if (activeBgCount > 0 && frame.cpuBig > 0.48) {
    contention = {
      detected: true,
      severity: Math.min(1, 0.35 + activeBgCount * 0.18),
      type: "BG_IO_CPU_CONTENTION",
      summary: `Background jobs (${offendingPackages.length}) sharing big-cluster cycles with foreground`,
      offendingPackages,
    };
  }

  return {
    countsByCategory,
    foregroundPriority,
    bgQueueDepth: activeBgCount,
    contention,
    latencyMs: Math.max(0.02, performance.now() - t0),
  };
}
