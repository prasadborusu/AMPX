"""
AMPX Layer 1/3 Synthetic Perfetto-Style Telemetry Trace Generator.

Generates realistic, noisy, multi-scenario smartphone telemetry traces
for training the Layer 3 On-Device ML Prediction Engine.
"""

from __future__ import annotations

import json
from pathlib import Path
import numpy as np
import pandas as pd


SCENARIOS = [
    "heavy_gaming_sync",
    "video_call_backup",
    "nav_music_weak_signal",
    "idle_overnight_drain",
    "burst_camera_social",
]


def generate_scenario_trace(
    scenario: str, duration_s: int = 300, seed: int = 42
) -> pd.DataFrame:
    rng = np.random.default_rng(seed)
    t = np.arange(duration_s, dtype=np.float32)

    # Base workload profiles
    if scenario == "heavy_gaming_sync":
        fg_cpu_base = 0.62 + 0.14 * np.sin(t / 11.0) + 0.08 * np.sin(t / 3.7)
        gpu_base = 0.72 + 0.15 * np.sin(t / 9.0 + 0.5)
        bg_burst = ((t % 45) < 14).astype(np.float32) * 0.28
        fg_priority = 1.0
        network_dbm = -82.0 + rng.normal(0, 2.5, duration_s)
    elif scenario == "video_call_backup":
        fg_cpu_base = 0.44 + 0.08 * np.sin(t / 15.0)
        gpu_base = 0.34 + 0.06 * np.cos(t / 12.0)
        bg_burst = ((t % 60) < 22).astype(np.float32) * 0.32
        fg_priority = 0.9
        network_dbm = -91.0 + rng.normal(0, 3.0, duration_s)
    elif scenario == "nav_music_weak_signal":
        fg_cpu_base = 0.32 + 0.07 * np.sin(t / 19.0)
        gpu_base = 0.28 + 0.05 * np.sin(t / 14.0)
        bg_burst = ((t % 50) < 12).astype(np.float32) * 0.18
        fg_priority = 0.85
        network_dbm = -108.0 + 6.0 * np.sin(t / 25.0) + rng.normal(0, 3.5, duration_s)
    elif scenario == "idle_overnight_drain":
        fg_cpu_base = 0.03 + 0.01 * np.sin(t / 30.0)
        gpu_base = 0.01 + 0.005 * np.abs(np.sin(t / 40.0))
        bg_burst = ((t % 75) < 10).astype(np.float32) * 0.22
        fg_priority = 0.1
        network_dbm = -88.0 + rng.normal(0, 2.0, duration_s)
    else:  # burst_camera_social
        burst = ((t % 35) < 9).astype(np.float32)
        fg_cpu_base = 0.26 + 0.45 * burst
        gpu_base = 0.20 + 0.50 * burst
        bg_burst = ((t % 40) < 15).astype(np.float32) * 0.24
        fg_priority = 0.95
        network_dbm = -86.0 + rng.normal(0, 2.5, duration_s)

    noise_cpu = rng.normal(0, 0.035, duration_s)
    noise_gpu = rng.normal(0, 0.03, duration_s)

    total_cpu = np.clip(fg_cpu_base + bg_burst + noise_cpu, 0.02, 0.99)
    big_load = np.clip(total_cpu * 1.15 - 0.10 + rng.normal(0, 0.03, duration_s), 0.01, 0.99)
    little_load = np.clip(total_cpu * 0.75 + bg_burst * 0.5 + rng.normal(0, 0.025, duration_s), 0.02, 0.99)
    gpu_load = np.clip(gpu_base + rng.normal(0, 0.03, duration_s), 0.01, 0.99)

    ram_pressure = np.clip(
        0.35 + 0.35 * total_cpu + 0.20 * bg_burst + rng.normal(0, 0.02, duration_s),
        0.10,
        0.98,
    )
    bg_queue_depth = np.clip(
        np.round(1.0 + 7.0 * (bg_burst > 0.05).astype(np.float32) + rng.normal(0, 0.8, duration_s)),
        0,
        12,
    )
    contention_score = np.clip(
        0.55 * (fg_cpu_base * bg_burst * 4.0) + 0.25 * ram_pressure + 0.20 * (gpu_load > 0.6),
        0.0,
        1.0,
    )

    # Simulate realistic thermal RC dynamics & power draw
    soc_temp = np.zeros(duration_s, dtype=np.float32)
    skin_temp = np.zeros(duration_s, dtype=np.float32)
    power_mw = np.zeros(duration_s, dtype=np.float32)

    soc_temp[0] = 33.5 + rng.uniform(-1.0, 1.5)
    skin_temp[0] = 31.0 + rng.uniform(-0.5, 1.0)

    ambient = 26.0
    for i in range(duration_s):
        modem_penalty = max(0.0, (-network_dbm[i] - 90.0) * 18.0)
        dyn_power = (
            420.0
            + 2100.0 * (big_load[i] ** 1.6)
            + 650.0 * (little_load[i] ** 1.2)
            + 1850.0 * (gpu_load[i] ** 1.5)
            + modem_penalty
            + rng.normal(0, 45.0)
        )
        power_mw[i] = float(np.clip(dyn_power, 180.0, 6800.0))

        if i > 0:
            # First-order RC thermal model
            heat_in = power_mw[i] * 0.0029
            cooling_soc = (soc_temp[i - 1] - ambient) * 0.028
            soc_temp[i] = float(np.clip(soc_temp[i - 1] + heat_in - cooling_soc, 25.0, 56.0))
            skin_temp[i] = float(
                np.clip(skin_temp[i - 1] + 0.04 * (soc_temp[i] - skin_temp[i - 1]) - 0.015 * (skin_temp[i - 1] - ambient), 24.0, 48.0)
            )

    df = pd.DataFrame(
        {
            "t": t,
            "scenario": scenario,
            "big_load": big_load,
            "little_load": little_load,
            "gpu_load": gpu_load,
            "ram_pressure": ram_pressure,
            "soc_temp": soc_temp,
            "skin_temp": skin_temp,
            "power_mw": power_mw,
            "bg_queue_depth": bg_queue_depth,
            "fg_priority": np.full(duration_s, fg_priority, dtype=np.float32),
            "network_dbm": network_dbm,
            "contention_score": contention_score,
            "bg_burst": bg_burst,
        }
    )
    return df


def build_dataset(out_dir: Path, traces_per_scenario: int = 4, duration_s: int = 360) -> pd.DataFrame:
    out_dir.mkdir(parents=True, exist_ok=True)
    frames = []
    seed = 100
    for sc in SCENARIOS:
        for _ in range(traces_per_scenario):
            frames.append(generate_scenario_trace(sc, duration_s=duration_s, seed=seed))
            seed += 17
    full_df = pd.concat(frames, ignore_index=True)
    full_df.to_csv(out_dir / "ampx_telemetry_traces.csv", index=False)

    # Also save one sample Perfetto-style JSON trace for dashboard import testing
    sample = full_df[full_df["scenario"] == "heavy_gaming_sync"].head(120).to_dict(orient="records")
    (out_dir / "sample_perfetto_trace.json").write_text(json.dumps({"traceEvents": sample}, indent=2))
    return full_df


if __name__ == "__main__":
    df = build_dataset(Path(__file__).parent / "artifacts")
    print(f"Generated {len(df)} telemetry frames across {len(SCENARIOS)} scenarios.")
