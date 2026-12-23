import { ProcessWorkload, ScenarioConfig, ScenarioId } from "./types";

export const SCENARIOS: ScenarioConfig[] = [
  {
    id: "heavy_gaming_sync",
    name: "Heavy Gaming + Background Sync",
    subtitle: "Genshin-class 60fps Vulkan + Photos Cloud Sync + Play Store OTA",
    durationS: 180,
    targetFrameMs: 16.67,
    foregroundApp: "com.mihoyo.genshin.sim",
    description:
      "Sustained high GPU/big-core load colliding with periodic 14s cloud sync & OTA indexing bursts. Tests thermal spike prediction and safe background deferral.",
    seed: 101,
  },
  {
    id: "video_call_backup",
    name: "Video Call + Cloud Backup",
    subtitle: "WebRTC 1080p30 + Drive Encrypted Backup + Media Transcode",
    durationS: 180,
    targetFrameMs: 33.33,
    foregroundApp: "com.google.android.apps.tachyon",
    description:
      "Latency-sensitive camera/encoder pipeline contending with heavy background upload & encryption threads.",
    seed: 202,
  },
  {
    id: "nav_music_weak_signal",
    name: "Navigation + Music + Weak Signal",
    subtitle: "Maps Turn-by-Turn + Audio Decode + -108dBm LTE Modem Tail",
    durationS: 180,
    targetFrameMs: 16.67,
    foregroundApp: "com.google.android.apps.maps",
    description:
      "Modem power amplification under weak cellular signal (-108 dBm) plus GPS/UI rendering and background telemetry uploads.",
    seed: 303,
  },
  {
    id: "idle_overnight_drain",
    name: "Idle Overnight Drain",
    subtitle: "Screen-Off Doze + Periodic Wakelocks + App Indexing",
    durationS: 180,
    targetFrameMs: 16.67,
    foregroundApp: "com.android.systemui.doze",
    description:
      "Low-power baseline with periodic background wakelocks. Tests aggressive job batching into maintenance windows.",
    seed: 404,
  },
];

export class SeededRng {
  private state: number;
  constructor(seed: number) {
    this.state = seed >>> 0 || 1;
  }
  next(): number {
    let x = this.state;
    x ^= x << 13;
    x ^= x >>> 17;
    x ^= x << 5;
    this.state = x >>> 0;
    return this.state / 4294967296;
  }
  normal(mean = 0, std = 1): number {
    const u1 = Math.max(1e-7, this.next());
    const u2 = this.next();
    const z = Math.sqrt(-2.0 * Math.log(u1)) * Math.cos(2.0 * Math.PI * u2);
    return mean + z * std;
  }
}

export function createInitialProcesses(scenarioId: ScenarioId): ProcessWorkload[] {
  if (scenarioId === "heavy_gaming_sync") {
    return [
      {
        pid: 4102,
        pkg: "com.mihoyo.genshin.sim",
        label: "Vulkan Game Engine",
        category: "FOREGROUND_INTERACTIVE",
        cpuDemand: 0.56,
        gpuDemand: 0.72,
        ramMb: 2840,
        networkKbps: 180,
        isDeferrable: false,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 180,
        clusterAffinity: "BIG",
        standbyBucket: "ACTIVE",
      },
      {
        pid: 1120,
        pkg: "com.android.surfaceflinger",
        label: "SurfaceFlinger / HWUI",
        category: "URGENT_SYSTEM",
        cpuDemand: 0.12,
        gpuDemand: 0.08,
        ramMb: 340,
        networkKbps: 0,
        isDeferrable: false,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 180,
        clusterAffinity: "MID",
        standbyBucket: "ACTIVE",
      },
      {
        pid: 6214,
        pkg: "com.google.android.apps.photos",
        label: "Photos Cloud Sync",
        category: "DEFERRABLE_BACKGROUND",
        cpuDemand: 0.22,
        gpuDemand: 0.0,
        ramMb: 480,
        networkKbps: 4200,
        isDeferrable: true,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 60,
        clusterAffinity: "AUTO",
        standbyBucket: "WORKING_SET",
      },
      {
        pid: 7408,
        pkg: "com.android.vending.ota",
        label: "Play Store Delta Patch",
        category: "DEFERRABLE_BACKGROUND",
        cpuDemand: 0.18,
        gpuDemand: 0.0,
        ramMb: 390,
        networkKbps: 2800,
        isDeferrable: true,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 50,
        clusterAffinity: "AUTO",
        standbyBucket: "FREQUENT",
      },
    ];
  }

  if (scenarioId === "video_call_backup") {
    return [
      {
        pid: 5100,
        pkg: "com.google.android.apps.tachyon",
        label: "WebRTC Video Encode",
        category: "FOREGROUND_INTERACTIVE",
        cpuDemand: 0.42,
        gpuDemand: 0.34,
        ramMb: 1120,
        networkKbps: 2400,
        isDeferrable: false,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 180,
        clusterAffinity: "BIG",
        standbyBucket: "ACTIVE",
      },
      {
        pid: 5140,
        pkg: "com.android.camera.hal",
        label: "ISP / Camera HAL",
        category: "FOREGROUND_BG_ASSIST",
        cpuDemand: 0.16,
        gpuDemand: 0.12,
        ramMb: 410,
        networkKbps: 0,
        isDeferrable: false,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 180,
        clusterAffinity: "MID",
        standbyBucket: "ACTIVE",
      },
      {
        pid: 8012,
        pkg: "com.cloud.drive.backup",
        label: "Encrypted Cloud Backup",
        category: "DEFERRABLE_BACKGROUND",
        cpuDemand: 0.25,
        gpuDemand: 0.0,
        ramMb: 520,
        networkKbps: 3800,
        isDeferrable: true,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 65,
        clusterAffinity: "AUTO",
        standbyBucket: "WORKING_SET",
      },
      {
        pid: 8301,
        pkg: "com.android.providers.media",
        label: "MediaStore Indexer",
        category: "DEFERRABLE_BACKGROUND",
        cpuDemand: 0.14,
        gpuDemand: 0.0,
        ramMb: 280,
        networkKbps: 0,
        isDeferrable: true,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 45,
        clusterAffinity: "AUTO",
        standbyBucket: "FREQUENT",
      },
    ];
  }

  if (scenarioId === "nav_music_weak_signal") {
    return [
      {
        pid: 3102,
        pkg: "com.google.android.apps.maps",
        label: "Maps GL Renderer",
        category: "FOREGROUND_INTERACTIVE",
        cpuDemand: 0.30,
        gpuDemand: 0.28,
        ramMb: 890,
        networkKbps: 420,
        isDeferrable: false,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 180,
        clusterAffinity: "BIG",
        standbyBucket: "ACTIVE",
      },
      {
        pid: 3290,
        pkg: "com.spotify.music.decode",
        label: "Audio Codec DSP/Thread",
        category: "FOREGROUND_BG_ASSIST",
        cpuDemand: 0.11,
        gpuDemand: 0.0,
        ramMb: 240,
        networkKbps: 192,
        isDeferrable: false,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 180,
        clusterAffinity: "LITTLE",
        standbyBucket: "ACTIVE",
      },
      {
        pid: 9011,
        pkg: "com.telemetry.analytics.bg",
        label: "Background Telemetry Sync",
        category: "DEFERRABLE_BACKGROUND",
        cpuDemand: 0.16,
        gpuDemand: 0.0,
        ramMb: 310,
        networkKbps: 1100,
        isDeferrable: true,
        deferredRemainingS: 0,
        completedWorkUnits: 0,
        totalWorkUnits: 48,
        clusterAffinity: "AUTO",
        standbyBucket: "FREQUENT",
      },
    ];
  }

  // idle_overnight_drain or custom_trace
  return [
    {
      pid: 1001,
      pkg: "com.android.systemui.doze",
      label: "AOD / Doze Controller",
      category: "URGENT_SYSTEM",
      cpuDemand: 0.03,
      gpuDemand: 0.01,
      ramMb: 180,
      networkKbps: 0,
      isDeferrable: false,
      deferredRemainingS: 0,
      completedWorkUnits: 0,
      totalWorkUnits: 180,
      clusterAffinity: "LITTLE",
      standbyBucket: "ACTIVE",
    },
    {
      pid: 9201,
      pkg: "com.social.feed.prefetch",
      label: "Social Feed Prefetch",
      category: "DEFERRABLE_BACKGROUND",
      cpuDemand: 0.15,
      gpuDemand: 0.0,
      ramMb: 340,
      networkKbps: 1600,
      isDeferrable: true,
      deferredRemainingS: 0,
      completedWorkUnits: 0,
      totalWorkUnits: 42,
      clusterAffinity: "AUTO",
      standbyBucket: "RARE",
    },
    {
      pid: 9244,
      pkg: "com.android.search.indexing",
      label: "On-Device Search Index",
      category: "DEFERRABLE_BACKGROUND",
      cpuDemand: 0.13,
      gpuDemand: 0.0,
      ramMb: 290,
      networkKbps: 0,
      isDeferrable: true,
      deferredRemainingS: 0,
      completedWorkUnits: 0,
      totalWorkUnits: 38,
      clusterAffinity: "AUTO",
      standbyBucket: "RARE",
    },
  ];
}
