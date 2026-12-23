import { AdpfAction, ClusterTarget, PolicyDecision, StandbyBucket, TelemetryFrame } from "./types";

/**
 * Layer 5: Resource Coordination (Simulated ADPF / Android OS Interface).
 * Maps Layer 4 policy decisions to Android abstractions:
 *   - PerformanceHintManager.Session.updateTargetWorkDuration()
 *   - PowerManager.getThermalHeadroom()
 *   - JobScheduler / WorkManager deferral & App Standby Buckets
 *   - CPU cluster affinity (sched_setaffinity big vs LITTLE)
 */
export function coordinateAndroidResources(
  frame: TelemetryFrame,
  decision: PolicyDecision
): AdpfAction {
  const t0 = performance.now();

  // Android Thermal Headroom: 0.0 = cool, 1.0 = severe throttling threshold (43.5C)
  const thermalHeadroom = Math.max(0, (frame.socTempC - 28.0) / (43.5 - 28.0));

  const affinityAssignments: Array<{ pkg: string; cluster: ClusterTarget }> = [];
  const jobSchedulerDeferrals: Array<{ pkg: string; deferSeconds: number; bucket: StandbyBucket }> = [];

  for (const proc of frame.processes) {
    if (proc.category === "FOREGROUND_INTERACTIVE") {
      affinityAssignments.push({ pkg: proc.pkg, cluster: "BIG" });
    } else if (proc.category === "FOREGROUND_BG_ASSIST") {
      const target: ClusterTarget = decision.shiftedPackages.includes(proc.pkg) ? "LITTLE" : "MID";
      affinityAssignments.push({ pkg: proc.pkg, cluster: target });
    } else if (proc.category === "URGENT_SYSTEM") {
      affinityAssignments.push({ pkg: proc.pkg, cluster: "MID" });
    } else if (proc.category === "DEFERRABLE_BACKGROUND") {
      if (decision.deferredPackages.includes(proc.pkg)) {
        const deferSeconds = decision.actionType === "THERMAL_GUARDRAIL" ? 15 : 10;
        const bucket: StandbyBucket = decision.actionType === "BATCH_NETWORK" ? "RARE" : "FREQUENT";
        jobSchedulerDeferrals.push({ pkg: proc.pkg, deferSeconds, bucket });
        affinityAssignments.push({ pkg: proc.pkg, cluster: "LITTLE" });
      } else {
        affinityAssignments.push({ pkg: proc.pkg, cluster: "LITTLE" });
      }
    }
  }

  return {
    targetWorkDurationNs: decision.adpfTargetWorkDurationNs,
    thermalHeadroom,
    affinityAssignments,
    jobSchedulerDeferrals,
    latencyMs: Math.max(0.02, performance.now() - t0),
  };
}
