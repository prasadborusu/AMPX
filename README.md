# AMPX — Predictive Mobile Resource Intelligence

AMPX is an on-device machine-learning resource intelligence engine that sits inside the OS scheduling/power loop (via ADPF, `JobScheduler`, and `big.LITTLE` CPU affinity) to **amplify sustained foreground performance**, **prevent thermal throttling**, and **cut wasted energy** without starving background work.

```text
ml/                # PyTorch trace generator, trainer (AmpxPredictorNet), and exported weights
src/core/          # 6-layer TypeScript engine (telemetry, classifier, MLP, policy, ADPF, feedback)
src/components/    # OS-engineering dashboard, synchronized charts, and A/B benchmark suite
server/            # Live 1Hz Windows + ADB Android SSE telemetry bridge
aosp/amp_service/  # Native AOSP C++ daemon, init.ampx.rc, SELinux policy, ADPF/TFLite stubs
```

---

## 1. How AMPX Amplifies Performance (With vs. Without AMPX)

| Aspect | Without AMPX (Standard Reactive Android) | With AMPX (6-Layer Predictive Engine) |
|---|---|---|
| **Scheduling Trigger** | **Reactive**: waits until CPU/GPU saturates or SoC hits `43.5°C` thermal ceiling, then abruptly throttles. | **Predictive**: forecasts `t+1s / t+5s / t+10s` CPU/GPU demand and thermal spike probability *before* contention occurs. |
| **Background Interference** | Cloud sync, OTA delta, and indexing threads compete on `big` cores alongside the foreground game/call. | Automatically classifies tasks into 4 classes, defers `DEFERRABLE_BACKGROUND` jobs during peak load, and pins `FOREGROUND_BG_ASSIST` (e.g. audio decode) to `LITTLE` cores. |
| **Frame Latency & Drops** | Contention spikes push frame times past `16.67ms` (60fps target), causing visible jank. | Reserves `big` cluster + GPU headroom for `FOREGROUND_INTERACTIVE` threads and sends proactive ADPF `updateTargetWorkDuration()` hints. |
| **Thermal Headroom** | Heat builds up unchecked until kernel `thermald` clamps frequencies. | Sheds non-urgent background power early, keeping SoC **1.6–1.9°C cooler** under heavy load. |

---

## 2. End-to-End 6-Layer Architecture & Flowchart

![AMPX Repository Architecture Diagram](docs/ampx-architecture-diagram.jpg)

*Interactive map: [gitdiagram.com/prasadborusu/AMPX](https://gitdiagram.com/prasadborusu/AMPX)*

```mermaid
flowchart TD
    L1["Layer 1: Telemetry Engine\nbig.LITTLE CPU, GPU, RAM, Power, SoC Temp"] --> L2["Layer 2: Workload Analyzer\n4-Class Classifier and Contention Detector"]
    L2 --> L3["Layer 3: On-Device ML Predictor\nPyTorch MLP 16-48-32-9\nForecasts CPU/GPU, Energy, Thermal Spike"]
    L3 --> L4["Layer 4: Policy Optimizer\nMinimize J = wL*Latency + wE*Energy + wT*Thermal\nGuardrails: FG Priority and 43.2C Ceiling"]
    L4 --> L5["Layer 5: OS Resource Coordinator\nADPF Hints, JobScheduler, Cluster Affinity"]
    L5 --> OS["Android OS / SoC Hardware"]
    OS --> L6["Layer 6: Online Feedback Loop\nTracks MAE/RMSE and Tunes Weights"]
    L6 -. "Adapts bias and weights" .-> L3
    L6 -. "Tunes wL, wE, wT" .-> L4
    OS --> L1
```

---

## 3. Mathematical Model & Core Equations

### A. SoC Power & Thermal Physics (Layer 1)
Instantaneous power draw combines dynamic DVFS switching power ($P \propto C V^2 f \approx u^\alpha$), modem tail penalty under weak signal, and temperature-dependent static leakage:

$$P_{\text{total}}(t) = P_{\text{base}} + k_{\text{big}} \cdot u_{\text{big}}^{1.58} + k_{\text{little}} \cdot u_{\text{little}}^{1.18} + k_{\text{gpu}} \cdot u_{\text{gpu}}^{1.50} + P_{\text{modem}}(\text{dBm}) + k_{\text{leak}} \cdot \max(0, T_{\text{soc}} - 30)$$

SoC temperature evolves via a discrete first-order RC thermal network ($R_{\text{th}} = 0.004\,^\circ\text{C/mW}$):

$$T_{\text{soc}}(t+1) = T_{\text{soc}}(t) + 0.00024 \cdot P_{\text{total}}(t) - 0.06 \cdot \bigl(T_{\text{soc}}(t) - T_{\text{ambient}}\bigr)$$

### B. On-Device ML Forward Pass (Layer 3)
A compact Multi-Layer Perceptron (`16 → 48 → 32 → 9`, trained in `ml/train.py` on 5,700 windows, evaluated on 1,425 held-out windows) standardizes the 16-dimensional telemetry vector $\mathbf{x}$ and computes:

$$\hat{\mathbf{y}} = \sigma\Bigl(W_3 \,\text{ReLU}\bigl(W_2 \,\text{ReLU}(W_1 \tilde{\mathbf{x}} + \mathbf{b}_1) + \mathbf{b}_2\bigr) + \mathbf{b}_3\Bigr), \quad \tilde{x}_i = \frac{x_i - \mu_i}{\sigma_i}$$

Outputs $\hat{\mathbf{y}} \in [0,1]^9$ predict `cpu_t1`, `cpu_t5`, `cpu_t10`, `gpu_t1`, `gpu_t5`, `gpu_t10`, `energy_next`, `thermal_spike_prob`, and `deferrability_score` in **< 0.2 ms** per tick.  
**Held-out model quality (`ml/artifacts/training_report.json`)**: `cpu_t5` MAE `0.1068` / RMSE `0.1447`, `gpu_t5` MAE `0.0738`, energy MAE `256.34 mW`, thermal spike classification accuracy `100%` (on synthetic multi-scenario traces).

### C. Multi-Objective Policy Cost Function (Layer 4)
At each 1-second tick, Layer 4 evaluates the system state cost:

$$J = w_L \cdot \left(\frac{\text{FrameTime}}{\text{TargetFrameTime}}\right) + w_E \cdot \left(\frac{\hat{P}_{\text{next}}}{5500\text{ mW}}\right) + w_T \cdot \max\left(P_{\text{thermal}}, \frac{T_{\text{soc}} - 39.5}{5.0}\right)$$

Default weights $(w_L, w_E, w_T) = (0.42, 0.30, 0.28)$ are dynamically tuned by Layer 6 when thermal stress or frame drops occur, subject to hard guardrails:
1. **Foreground Protection**: Never defer `FOREGROUND_INTERACTIVE` or `URGENT_SYSTEM` threads.
2. **Thermal Ceiling**: Hard guardrail at $T_{\text{soc}} \ge 43.2\,^\circ\text{C}$ caps `big` cluster (72%) and GPU (78%) and defers background jobs.

### D. Online Feedback & Bias Correction (Layer 6)
When actual `t+1s` and `t+5s` telemetry arrives, Layer 6 computes rolling MAE/RMSE and updates the online bias term $\beta$:

$$\beta_{t+1} = \text{clip}\Bigl(\beta_t + 0.04 \cdot \bigl(u_{\text{actual}}(t) - \hat{u}_{t-1}(t)\bigr),\; -0.08,\; +0.08\Bigr)$$

---

## 4. Measured A/B Benchmark Results (Baseline vs. AMPX)

> **Note:** Simulated 180-second seeded trace benchmarks (`src/core/simulator.ts` → `runAbBenchmark`); hardware-in-the-loop ADB/Perfetto validation planned.

| Scenario | Baseline Energy | AMPX Energy | **Energy Saved** | Baseline p95 Latency | AMPX p95 Latency | **Peak SoC Temp** |
|---|---:|---:|---:|---:|---:|---:|
| **Heavy Gaming + Background Sync** (60fps / 16.67 ms target) | 161.42 mWh | 148.10 mWh | **8.25% saved** | 18.95 ms (1.67% drops) | **16.51 ms (0.00% drops)** | 40.21°C → **38.60°C** |
| **Video Call + Cloud Backup** (30fps / 33.33 ms target) | 107.28 mWh | 93.78 mWh | **12.58% saved** | 30.92 ms | **28.24 ms** (more headroom below 33.33 ms) | 35.99°C → **34.10°C** |
| **Navigation + Music + Weak Signal** | 77.41 mWh | 77.95 mWh | -0.70% (modem-bound) | 16.86 ms | **15.76 ms** | 33.74°C → **33.74°C** |
| **Idle Overnight Drain** | 30.41 mWh | 21.83 mWh | **28.21% saved** | 16.89 ms | **15.87 ms** | 33.53°C → **33.53°C** |

---

## 5. Quick Start (Live OS Telemetry + Dashboard)

```bash
# 1. (Optional) Re-train & export PyTorch ML model
python ml/train.py

# 2. Install Node dependencies
npm install

# 3. Terminal 1: Start Live OS / ADB Android Telemetry Bridge
npm run bridge

# 4. Terminal 2: Start Interactive Dashboard
npm run dev
```

## 6. Mobile / AOSP OS Integration
- **Stock Android (ADB Live)**: Plug in your phone with USB Debugging enabled; `npm run bridge` auto-detects `adb devices` and streams live device telemetry.
- **Rooted Stock OS (Magisk)** / **Full AOSP ROM**: See `aosp/amp_service/` (`Android.bp`, `init.ampx.rc`, `sepolicy/amp_service.te`, `AmpxService.cpp`, `AdpfHintWrapper.cpp`, `AmpxTfliteInference.cpp`).
