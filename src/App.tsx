import React, { useEffect, useRef, useState } from "react";
import {
  Activity,
  BarChart3,
  Cpu,
  Pause,
  Play,
  RotateCcw,
  StepForward,
  Upload,
  Zap,
} from "lucide-react";
import { ArchitecturePipeline } from "./components/ArchitecturePipeline";
import { BenchmarkReportView } from "./components/BenchmarkReportView";
import { DecisionLogPanel } from "./components/DecisionLogPanel";
import { TelemetryCharts } from "./components/TelemetryCharts";
import { TRAINED_MODEL_METADATA } from "./core/layer3_ml_predictor";
import { parsePerfettoJsonTrace } from "./core/layer1_telemetry";
import { SCENARIOS } from "./core/scenarios";
import { AmpxEngineRunner } from "./core/simulator";
import { PolicyDecision, ScenarioConfig, SimulationStepResult, TelemetryFrame } from "./core/types";

type ActiveTab = "telemetry" | "benchmark" | "ml_aosp";
type DataSourceMode = "LIVE_OS" | "SIMULATOR";

export function App() {
  const [activeTab, setActiveTab] = useState<ActiveTab>("telemetry");
  const [sourceMode, setSourceMode] = useState<DataSourceMode>("LIVE_OS");
  const [liveStatus, setLiveStatus] = useState<"connecting" | "connected" | "offline">("connecting");
  const [liveHostInfo, setLiveHostInfo] = useState<string>("");
  const [scenario, setScenario] = useState<ScenarioConfig>(SCENARIOS[0]);
  const [isRunning, setIsRunning] = useState<boolean>(true);
  const [speedMs, setSpeedMs] = useState<number>(350);
  const [ampxTrace, setAmpxTrace] = useState<SimulationStepResult[]>([]);
  const [baselineTrace, setBaselineTrace] = useState<SimulationStepResult[]>([]);
  const [decisions, setDecisions] = useState<PolicyDecision[]>([]);
  const [importNotice, setImportNotice] = useState<string | null>(null);

  const ampxRunnerRef = useRef<AmpxEngineRunner>(new AmpxEngineRunner(SCENARIOS[0], "AMPX"));
  const baseRunnerRef = useRef<AmpxEngineRunner>(new AmpxEngineRunner(SCENARIOS[0], "BASELINE"));
  const energyCumRef = useRef<number>(0);

  const resetSimulation = (nextScenario: ScenarioConfig) => {
    setScenario(nextScenario);
    ampxRunnerRef.current = new AmpxEngineRunner(nextScenario, "AMPX");
    baseRunnerRef.current = new AmpxEngineRunner(nextScenario, "BASELINE");
    energyCumRef.current = 0;
    setAmpxTrace([]);
    setBaselineTrace([]);
    setDecisions([]);
    setImportNotice(null);
  };

  const stepOnce = () => {
    const ampxStep = ampxRunnerRef.current.step();
    const baseStep = baseRunnerRef.current.step();
    setAmpxTrace((prev) => [...prev.slice(-179), ampxStep]);
    setBaselineTrace((prev) => [...prev.slice(-179), baseStep]);
    setDecisions((prev) => {
      if (ampxStep.decision.actionType === "STEADY_STATE" && prev.length > 0 && ampxStep.telemetry.tick % 5 !== 0) {
        return prev;
      }
      return [...prev.slice(-79), ampxStep.decision];
    });
  };

  // Live OS Telemetry SSE stream
  useEffect(() => {
    if (sourceMode !== "LIVE_OS" || !isRunning) return;
    setLiveStatus("connecting");
    const es = new EventSource("http://127.0.0.1:4100/api/telemetry/stream");
    es.onopen = () => setLiveStatus("connected");
    es.onerror = () => setLiveStatus("offline");
    es.onmessage = (ev) => {
      try {
        const raw = JSON.parse(ev.data);
        setLiveStatus("connected");
        setLiveHostInfo(`${raw.hostname} · ${raw.platform} · Bat ${raw.batteryPct}%`);
        energyCumRef.current += (raw.powerMw || 1500) / 3600;
        const frame: TelemetryFrame = {
          ...raw,
          energyCumulativeMwh: energyCumRef.current,
        };
        const ampxStep = ampxRunnerRef.current.stepFromExternalFrame(frame);
        setAmpxTrace((prev) => [...prev.slice(-179), ampxStep]);
        setDecisions((prev) => {
          if (ampxStep.decision.actionType === "STEADY_STATE" && prev.length > 0 && ampxStep.telemetry.tick % 5 !== 0) {
            return prev;
          }
          return [...prev.slice(-79), ampxStep.decision];
        });
      } catch {
        // ignore malformed frame
      }
    };
    return () => es.close();
  }, [sourceMode, isRunning]);

  // Simulator interval (only when sourceMode === "SIMULATOR")
  useEffect(() => {
    if (sourceMode !== "SIMULATOR" || !isRunning) return;
    const timer = setInterval(() => {
      stepOnce();
    }, speedMs);
    return () => clearInterval(timer);
  }, [sourceMode, isRunning, speedMs]);

  const handleTraceUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    if (!file) return;
    try {
      const text = await file.text();
      const frames = parsePerfettoJsonTrace(text);
      if (frames.length === 0) {
        setImportNotice("No valid traceEvents found in JSON.");
        return;
      }
      setIsRunning(false);
      setImportNotice(`Loaded ${frames.length} Perfetto trace frames from ${file.name}.`);
    } catch {
      setImportNotice("Failed to parse Perfetto JSON file.");
    }
  };

  const latestAmpx = ampxTrace[ampxTrace.length - 1] ?? null;
  const latestBase = baselineTrace[baselineTrace.length - 1] ?? null;
  const energySavedPct =
    latestAmpx && latestBase && latestBase.telemetry.energyCumulativeMwh > 0
      ? ((latestBase.telemetry.energyCumulativeMwh - latestAmpx.telemetry.energyCumulativeMwh) /
          latestBase.telemetry.energyCumulativeMwh) *
        100
      : 0;

  return (
    <div className="min-h-screen bg-[#07090e] text-slate-100 flex flex-col">
      {/* Top OS-Engineering Header */}
      <header className="border-b border-slate-800/90 bg-[#0a0d14]/95 backdrop-blur px-4 py-2.5 sticky top-0 z-30">
        <div className="max-w-[1600px] mx-auto flex flex-wrap items-center justify-between gap-3">
          <div className="flex items-center gap-3">
            <div className="h-8 w-8 rounded-md bg-gradient-to-br from-cyan-500 to-blue-600 flex items-center justify-center shadow-lg shadow-cyan-500/20">
              <Cpu className="w-4 h-4 text-white" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h1 className="text-sm font-bold tracking-tight text-white">
                  AMPX <span className="text-cyan-400 font-mono text-xs">v1.0</span>
                </h1>
                <span className="text-[10px] font-mono px-1.5 py-0.5 rounded bg-emerald-500/15 text-emerald-300 border border-emerald-500/30">
                  6-LAYER PREDICTIVE ENGINE
                </span>
              </div>
              <p className="text-[11px] text-slate-400">
                Predictive Mobile Resource Intelligence · PyTorch MLP + ADPF Coordinator
              </p>
            </div>
          </div>

          {/* Navigation Tabs */}
          <div className="flex items-center gap-1 bg-[#07090e] p-1 rounded-md border border-slate-800">
            <button
              onClick={() => setActiveTab("telemetry")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                activeTab === "telemetry"
                  ? "bg-slate-800 text-cyan-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Activity className="w-3.5 h-3.5" /> Live Telemetry
            </button>
            <button
              onClick={() => setActiveTab("benchmark")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                activeTab === "benchmark"
                  ? "bg-slate-800 text-cyan-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <BarChart3 className="w-3.5 h-3.5" /> A/B Benchmark
            </button>
            <button
              onClick={() => setActiveTab("ml_aosp")}
              className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-medium transition-colors ${
                activeTab === "ml_aosp"
                  ? "bg-slate-800 text-cyan-300"
                  : "text-slate-400 hover:text-slate-200"
              }`}
            >
              <Zap className="w-3.5 h-3.5" /> ML & AOSP C++
            </button>
          </div>

          {/* Live KPI Pill Strip */}
          <div className="flex items-center gap-3 font-mono text-xs">
            <div className="px-2.5 py-1 rounded bg-[#0c1018] border border-slate-800">
              <span className="text-slate-400">Tick: </span>
              <span className="text-white font-semibold">{latestAmpx?.telemetry.tick ?? 0}s</span>
            </div>
            <div className="px-2.5 py-1 rounded bg-[#0c1018] border border-slate-800">
              <span className="text-slate-400">Saved: </span>
              <span className="text-emerald-400 font-semibold">{energySavedPct.toFixed(1)}%</span>
            </div>
            <div className="px-2.5 py-1 rounded bg-[#0c1018] border border-slate-800">
              <span className="text-slate-400">SoC: </span>
              <span
                className={`font-semibold ${
                  (latestAmpx?.telemetry.socTempC ?? 34) >= 43 ? "text-red-400" : "text-orange-300"
                }`}
              >
                {latestAmpx ? latestAmpx.telemetry.socTempC.toFixed(1) : "33.8"}°C
              </span>
            </div>
          </div>
        </div>
      </header>

      <main className="flex-1 max-w-[1600px] w-full mx-auto p-4 space-y-3">
        {/* Scenario Launcher & Sim Controls */}
        {activeTab === "telemetry" && (
          <>
            <div className="rounded-lg border border-slate-800/90 bg-[#0c1018] p-3 flex flex-wrap items-center justify-between gap-3">
              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => {
                    setSourceMode("LIVE_OS");
                    resetSimulation(scenario);
                  }}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold border transition-colors ${
                    sourceMode === "LIVE_OS"
                      ? "bg-emerald-500/20 border-emerald-500/50 text-emerald-300"
                      : "bg-[#080b11] border-slate-800 text-slate-400 hover:text-slate-200"
                  }`}
                >
                  <span
                    className={`h-2 w-2 rounded-full ${
                      sourceMode === "LIVE_OS" && liveStatus === "connected"
                        ? "bg-emerald-400 animate-pulse"
                        : sourceMode === "LIVE_OS" && liveStatus === "offline"
                          ? "bg-red-400"
                          : "bg-slate-500"
                    }`}
                  />
                  Live OS Host (Real-Time)
                </button>
                <span className="text-slate-700">|</span>
                <span className="text-[11px] font-semibold uppercase tracking-wider text-slate-400 mr-1">
                  Simulators:
                </span>
                {SCENARIOS.map((sc) => (
                  <button
                    key={sc.id}
                    onClick={() => {
                      setSourceMode("SIMULATOR");
                      resetSimulation(sc);
                    }}
                    className={`px-2.5 py-1.5 rounded text-xs font-medium transition-colors border ${
                      sourceMode === "SIMULATOR" && scenario.id === sc.id
                        ? "bg-cyan-500/15 border-cyan-500/50 text-cyan-300"
                        : "bg-[#080b11] border-slate-800 text-slate-400 hover:text-slate-200"
                    }`}
                  >
                    {sc.name}
                  </button>
                ))}
              </div>

              <div className="flex flex-wrap items-center gap-2">
                <button
                  onClick={() => setIsRunning((r) => !r)}
                  className={`inline-flex items-center gap-1.5 px-3 py-1.5 rounded text-xs font-semibold transition-colors ${
                    isRunning
                      ? "bg-amber-500/20 text-amber-300 border border-amber-500/40"
                      : "bg-emerald-600 text-white hover:bg-emerald-500"
                  }`}
                >
                  {isRunning ? <Pause className="w-3.5 h-3.5" /> : <Play className="w-3.5 h-3.5" />}
                  {isRunning ? "Pause" : "Run"}
                </button>
                <button
                  onClick={stepOnce}
                  disabled={isRunning}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 bg-slate-900 text-xs text-slate-200 disabled:opacity-40"
                >
                  <StepForward className="w-3.5 h-3.5" /> Step
                </button>
                <button
                  onClick={() => resetSimulation(scenario)}
                  className="inline-flex items-center gap-1 px-2.5 py-1.5 rounded border border-slate-700 bg-slate-900 text-xs text-slate-200 hover:bg-slate-800"
                >
                  <RotateCcw className="w-3.5 h-3.5" /> Reset
                </button>
                <select
                  value={speedMs}
                  onChange={(e) => setSpeedMs(Number(e.target.value))}
                  className="px-2 py-1.5 rounded border border-slate-700 bg-slate-900 text-xs font-mono text-slate-200"
                >
                  <option value={1000}>1x (1000ms)</option>
                  <option value={350}>3x (350ms)</option>
                  <option value={120}>8x (120ms)</option>
                </select>
                <label className="inline-flex items-center gap-1.5 px-2.5 py-1.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs text-slate-300 cursor-pointer">
                  <Upload className="w-3.5 h-3.5" /> Import Perfetto JSON
                  <input
                    type="file"
                    accept=".json"
                    onChange={handleTraceUpload}
                    className="hidden"
                  />
                </label>
              </div>
            </div>

            {sourceMode === "LIVE_OS" && liveStatus === "offline" && (
              <div className="rounded border border-amber-500/40 bg-amber-950/20 px-3 py-2 text-xs font-mono text-amber-200 flex flex-wrap items-center justify-between gap-2">
                <span>
                  Live OS Bridge offline on <code>127.0.0.1:4100</code>. Start it with{" "}
                  <code className="text-white bg-black/40 px-1.5 py-0.5 rounded">npm run bridge</code> to stream real host CPU, RAM, foreground window & process priorities.
                </span>
                <button
                  onClick={() => {
                    setSourceMode("SIMULATOR");
                    resetSimulation(scenario);
                  }}
                  className="px-2 py-1 rounded bg-slate-800 text-slate-200 hover:bg-slate-700"
                >
                  Switch to Simulator
                </button>
              </div>
            )}
            {sourceMode === "LIVE_OS" && liveStatus === "connected" && liveHostInfo && (
              <div className="rounded border border-emerald-500/30 bg-emerald-950/15 px-3 py-1.5 text-xs font-mono text-emerald-300 flex items-center justify-between">
                <span>STREAMING REAL-TIME OS TELEMETRY: {liveHostInfo}</span>
                <span>FG: {latestAmpx?.telemetry.foregroundApp ?? "—"}</span>
              </div>
            )}
            {importNotice && (
              <div className="rounded border border-cyan-500/40 bg-cyan-950/20 px-3 py-2 text-xs font-mono text-cyan-200">
                {importNotice}
              </div>
            )}

            {/* 6-Layer Architecture Live Pipeline */}
            <ArchitecturePipeline latest={latestAmpx} />

            {/* Real-Time Telemetry Charts */}
            <TelemetryCharts ampxTrace={ampxTrace} baselineTrace={baselineTrace} />

            {/* Decision Log & Active Process Table */}
            <DecisionLogPanel
              decisions={decisions}
              processes={latestAmpx?.telemetry.processes ?? []}
            />
          </>
        )}

        {activeTab === "benchmark" && <BenchmarkReportView initialScenario={scenario} />}

        {activeTab === "ml_aosp" && (
          <div className="grid grid-cols-1 lg:grid-cols-2 gap-4">
            <div className="rounded-lg border border-slate-800/90 bg-[#0c1018] p-4 space-y-3">
              <h2 className="text-sm font-semibold text-white">
                Layer 3: Trained PyTorch On-Device ML Model
              </h2>
              <p className="text-xs text-slate-400">
                Trained offline via <code className="text-cyan-300">ml/train.py</code> on 7,125
                multi-scenario telemetry windows and exported to{" "}
                <code className="text-cyan-300">src/ml/ampx_model_weights.json</code> for
                sub-millisecond in-app forward-pass inference.
              </p>
              <div className="grid grid-cols-2 gap-2 text-xs font-mono">
                <div className="p-2.5 rounded bg-[#080b11] border border-slate-800">
                  <div className="text-slate-400">Architecture</div>
                  <div className="text-white mt-0.5">{TRAINED_MODEL_METADATA.model}</div>
                </div>
                <div className="p-2.5 rounded bg-[#080b11] border border-slate-800">
                  <div className="text-slate-400">Train / Test Split</div>
                  <div className="text-white mt-0.5">
                    {TRAINED_MODEL_METADATA.samples_train} / {TRAINED_MODEL_METADATA.samples_test}
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#080b11] border border-slate-800">
                  <div className="text-slate-400">CPU t+5s MAE / RMSE</div>
                  <div className="text-emerald-400 mt-0.5">
                    {(TRAINED_MODEL_METADATA.metrics.cpu_t5_mae * 100).toFixed(2)}% /{" "}
                    {(TRAINED_MODEL_METADATA.metrics.cpu_t5_rmse * 100).toFixed(2)}%
                  </div>
                </div>
                <div className="p-2.5 rounded bg-[#080b11] border border-slate-800">
                  <div className="text-slate-400">Thermal Spike Accuracy</div>
                  <div className="text-cyan-300 mt-0.5">
                    {(TRAINED_MODEL_METADATA.metrics.thermal_spike_accuracy * 100).toFixed(1)}%
                  </div>
                </div>
              </div>
            </div>

            <div className="rounded-lg border border-slate-800/90 bg-[#0c1018] p-4 space-y-3">
              <h2 className="text-sm font-semibold text-white">
                AOSP Native C++ Integration Skeleton
              </h2>
              <p className="text-xs text-slate-400">
                Production deployment bridge located in <code className="text-cyan-300">aosp/amp_service/</code>:
              </p>
              <ul className="space-y-1.5 text-xs font-mono text-slate-300">
                <li className="p-2 rounded bg-[#080b11] border border-slate-800">
                  <span className="text-cyan-300">aosp/amp_service/Android.bp</span> — Soong build target for vendor/system_ext native daemon
                </li>
                <li className="p-2 rounded bg-[#080b11] border border-slate-800">
                  <span className="text-cyan-300">src/AmpxService.cpp</span> — Closed-loop 1Hz/10Hz telemetry & policy daemon
                </li>
                <li className="p-2 rounded bg-[#080b11] border border-slate-800">
                  <span className="text-cyan-300">src/AdpfHintWrapper.cpp</span> — NDK{" "}
                  <code>APerformanceHintManager</code> & <code>AThermalManager</code> wrapper
                </li>
                <li className="p-2 rounded bg-[#080b11] border border-slate-800">
                  <span className="text-cyan-300">src/AmpxTfliteInference.cpp</span> — TFLite C++ / NNAPI delegate inference stub
                </li>
              </ul>
            </div>
          </div>
        )}
      </main>
    </div>
  );
}

export default App;
