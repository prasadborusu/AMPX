export type WorkloadCategory =
  | "FOREGROUND_INTERACTIVE"
  | "FOREGROUND_BG_ASSIST"
  | "URGENT_SYSTEM"
  | "DEFERRABLE_BACKGROUND";

export type ClusterTarget = "BIG" | "MID" | "LITTLE" | "AUTO";

export type StandbyBucket = "ACTIVE" | "WORKING_SET" | "FREQUENT" | "RARE" | "RESTRICTED";

export type ScenarioId =
  | "heavy_gaming_sync"
  | "video_call_backup"
  | "nav_music_weak_signal"
  | "idle_overnight_drain"
  | "custom_trace";

export interface ProcessWorkload {
  pid: number;
  pkg: string;
  label: string;
  category: WorkloadCategory;
  cpuDemand: number; // 0..1 normalized single-cluster equivalent
  gpuDemand: number; // 0..1
  ramMb: number;
  networkKbps: number;
  isDeferrable: boolean;
  deferredRemainingS: number;
  completedWorkUnits: number;
  totalWorkUnits: number;
  clusterAffinity: ClusterTarget;
  standbyBucket: StandbyBucket;
}

export interface TelemetryFrame {
  tick: number; // seconds
  cpuBig: number; // 0..1 (4x Cortex-X/A7xx big cluster)
  cpuLittle: number; // 0..1 (4x Cortex-A5xx little cluster)
  cpuPerCore: number[]; // 8 cores: [0..3]=LITTLE, [4..7]=BIG
  gpuLoad: number; // 0..1
  ramPressure: number; // 0..1 (LMK pressure)
  lmkKills: number;
  powerMw: number; // mW instantaneous
  batteryCurrentMa: number; // mA @ ~3.85V
  energyCumulativeMwh: number; // mWh
  socTempC: number; // °C
  skinTempC: number; // °C
  networkDbm: number; // dBm
  frameTimeMs: number; // ms (16.6ms = 60fps, 8.3ms = 120fps)
  targetFrameMs: number;
  frameDropped: boolean;
  thermalThrottling: boolean;
  foregroundApp: string;
  processes: ProcessWorkload[];
}

export interface ContentionEvent {
  detected: boolean;
  severity: number; // 0..1
  type: "NONE" | "THERMAL_CPU_CONTENTION" | "BG_IO_CPU_CONTENTION" | "MODEM_THERMAL_CONTENTION" | "MEMORY_PRESSURE";
  summary: string;
  offendingPackages: string[];
}

export interface WorkloadAnalysis {
  countsByCategory: Record<WorkloadCategory, number>;
  foregroundPriority: number; // 0..1
  bgQueueDepth: number;
  contention: ContentionEvent;
  latencyMs: number; // Layer 2 execution latency
}

export interface MlPrediction {
  cpuT1: number;
  cpuT5: number;
  cpuT10: number;
  gpuT1: number;
  gpuT5: number;
  gpuT10: number;
  predictedPowerMw: number;
  thermalSpikeProb: number; // 0..1
  deferrabilityScore: number; // 0..1
  inferenceLatencyMs: number; // Layer 3 execution latency
}

export interface PolicyWeights {
  wLatency: number;
  wEnergy: number;
  wThermal: number;
}

export interface PolicyDecision {
  tick: number;
  actionType:
    | "STEADY_STATE"
    | "DEFER_BACKGROUND"
    | "SHIFT_TO_LITTLE"
    | "ADPF_BOOST"
    | "THERMAL_GUARDRAIL"
    | "BATCH_NETWORK";
  deferredPackages: string[];
  shiftedPackages: string[];
  bigClusterCap: number; // 0.3..1.0
  gpuCap: number; // 0.4..1.0
  adpfTargetWorkDurationNs: number;
  costScore: number;
  guardrailTriggered: string | null;
  reason: string;
  latencyMs: number; // Layer 4 execution latency
}

export interface AdpfAction {
  targetWorkDurationNs: number;
  thermalHeadroom: number; // 0..1+ (1.0 = throttling threshold)
  affinityAssignments: Array<{ pkg: string; cluster: ClusterTarget }>;
  jobSchedulerDeferrals: Array<{ pkg: string; deferSeconds: number; bucket: StandbyBucket }>;
  latencyMs: number; // Layer 5 execution latency
}

export interface FeedbackMetrics {
  samplesEvaluated: number;
  cpuMaeT5: number;
  cpuRmseT5: number;
  gpuMaeT5: number;
  thermalBrier: number;
  onlineBiasCorrection: number;
  weights: PolicyWeights;
  lastAdjustmentNote: string;
  latencyMs: number; // Layer 6 execution latency
}

export interface SimulationStepResult {
  telemetry: TelemetryFrame;
  analysis: WorkloadAnalysis;
  prediction: MlPrediction;
  decision: PolicyDecision;
  coordination: AdpfAction;
  feedback: FeedbackMetrics;
  layerLatenciesMs: [number, number, number, number, number, number];
}

export interface ScenarioConfig {
  id: ScenarioId;
  name: string;
  subtitle: string;
  durationS: number;
  targetFrameMs: number;
  foregroundApp: string;
  description: string;
  seed: number;
}

export interface ModeMetricsSummary {
  mode: "BASELINE" | "AMPX";
  totalEnergyMwh: number;
  avgPowerMw: number;
  frameLatencyP50Ms: number;
  frameLatencyP95Ms: number;
  frameLatencyP99Ms: number;
  frameDropRatePct: number;
  peakSocTempC: number;
  thermalThrottleSeconds: number;
  bgCompletionRatePct: number;
  totalBgUnitsCompleted: number;
  totalBgUnitsScheduled: number;
}

export interface BenchmarkComparison {
  scenario: ScenarioConfig;
  timestampIso: string;
  baseline: ModeMetricsSummary;
  ampx: ModeMetricsSummary;
  energySavedMwh: number;
  energySavedPct: number;
  p95LatencyDeltaMs: number;
  peakTempDeltaC: number;
  throttleTimeSavedS: number;
  baselineTrace: SimulationStepResult[];
  ampxTrace: SimulationStepResult[];
}
