import React from "react";
import { ArrowRight, Cpu, Activity, BrainCircuit, Scale, Sliders, RefreshCw } from "lucide-react";
import { SimulationStepResult } from "../core/types";

interface ArchitecturePipelineProps {
  latest: SimulationStepResult | null;
}

export const ArchitecturePipeline: React.FC<ArchitecturePipelineProps> = ({ latest }) => {
  const layers = [
    {
      id: "L1",
      name: "Telemetry Engine",
      subtitle: "big.LITTLE / GPU / RC Thermal",
      icon: Activity,
      latency: latest ? `${latest.layerLatenciesMs[0].toFixed(2)}ms` : "—",
      metric: latest
        ? `SoC ${latest.telemetry.socTempC.toFixed(1)}°C | ${(latest.telemetry.powerMw / 1000).toFixed(2)}W`
        : "Waiting",
      active: !!latest,
      accent: "border-cyan-500/40 bg-cyan-950/20 text-cyan-300",
    },
    {
      id: "L2",
      name: "Workload Analyzer",
      subtitle: "4-Class + Contention",
      icon: Cpu,
      latency: latest ? `${latest.layerLatenciesMs[1].toFixed(2)}ms` : "—",
      metric: latest
        ? latest.analysis.contention.detected
          ? `Contention ${(latest.analysis.contention.severity * 100).toFixed(0)}%`
          : `BG Queue: ${latest.analysis.bgQueueDepth}`
        : "Waiting",
      active: latest?.analysis.contention.detected ?? false,
      accent: latest?.analysis.contention.detected
        ? "border-amber-500/50 bg-amber-950/25 text-amber-300"
        : "border-slate-700/80 bg-slate-900/50 text-slate-300",
    },
    {
      id: "L3",
      name: "On-Device ML",
      subtitle: "PyTorch MLP (16→48→32→9)",
      icon: BrainCircuit,
      latency: latest ? `${latest.layerLatenciesMs[2].toFixed(2)}ms` : "—",
      metric: latest
        ? `t+5s CPU ${(latest.prediction.cpuT5 * 100).toFixed(0)}% | P(Thm) ${(latest.prediction.thermalSpikeProb * 100).toFixed(0)}%`
        : "Waiting",
      active: (latest?.prediction.thermalSpikeProb ?? 0) > 0.5,
      accent: "border-purple-500/40 bg-purple-950/20 text-purple-300",
    },
    {
      id: "L4",
      name: "Policy Optimizer",
      subtitle: "Cost J(Lat, Eng, Thm)",
      icon: Scale,
      latency: latest ? `${latest.layerLatenciesMs[3].toFixed(2)}ms` : "—",
      metric: latest ? `${latest.decision.actionType}` : "Waiting",
      active: latest ? latest.decision.actionType !== "STEADY_STATE" : false,
      accent:
        latest && latest.decision.actionType !== "STEADY_STATE"
          ? "border-emerald-500/50 bg-emerald-950/25 text-emerald-300"
          : "border-slate-700/80 bg-slate-900/50 text-slate-300",
    },
    {
      id: "L5",
      name: "ADPF Coordinator",
      subtitle: "Hint API / JobScheduler",
      icon: Sliders,
      latency: latest ? `${latest.layerLatenciesMs[4].toFixed(2)}ms` : "—",
      metric: latest
        ? `Hint ${(latest.coordination.targetWorkDurationNs / 1e6).toFixed(1)}ms | Def ${latest.coordination.jobSchedulerDeferrals.length}`
        : "Waiting",
      active: (latest?.coordination.jobSchedulerDeferrals.length ?? 0) > 0,
      accent: "border-sky-500/40 bg-sky-950/20 text-sky-300",
    },
    {
      id: "L6",
      name: "Online Feedback",
      subtitle: "MAE/RMSE + Weight Tuning",
      icon: RefreshCw,
      latency: latest ? `${latest.layerLatenciesMs[5].toFixed(2)}ms` : "—",
      metric: latest
        ? `MAE ${(latest.feedback.cpuMaeT5 * 100).toFixed(1)}% | wT ${latest.feedback.weights.wThermal.toFixed(2)}`
        : "Waiting",
      active: (latest?.feedback.samplesEvaluated ?? 0) > 0,
      accent: "border-indigo-500/40 bg-indigo-950/20 text-indigo-300",
    },
  ];

  const totalLoopMs = latest
    ? latest.layerLatenciesMs.reduce((a, b) => a + b, 0).toFixed(2)
    : "0.00";

  return (
    <div className="rounded-lg border border-slate-800/90 bg-[#0c1018] p-3">
      <div className="mb-2.5 flex items-center justify-between">
        <div className="flex items-center gap-2">
          <span className="h-2 w-2 rounded-full bg-emerald-400 animate-pulse" />
          <h2 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            6-Layer AMPX Closed-Loop Architecture
          </h2>
        </div>
        <span className="text-[11px] font-mono text-slate-400">
          Loop Overhead: <span className="text-emerald-400 font-semibold">{totalLoopMs} ms</span> / 1000ms tick
        </span>
      </div>

      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-6 gap-2">
        {layers.map((layer, idx) => {
          const Icon = layer.icon;
          return (
            <div key={layer.id} className="relative flex items-stretch">
              <div className={`w-full rounded-md border p-2.5 transition-colors ${layer.accent}`}>
                <div className="flex items-center justify-between mb-1">
                  <span className="text-[10px] font-mono font-bold px-1.5 py-0.5 rounded bg-black/40">
                    {layer.id}
                  </span>
                  <span className="text-[10px] font-mono opacity-80">{layer.latency}</span>
                </div>
                <div className="flex items-center gap-1.5 text-xs font-semibold text-white">
                  <Icon className="w-3.5 h-3.5 shrink-0" />
                  <span className="truncate">{layer.name}</span>
                </div>
                <div className="text-[10px] text-slate-400 truncate mt-0.5">{layer.subtitle}</div>
                <div className="mt-2 pt-1.5 border-t border-white/10 text-[10px] font-mono text-slate-200 truncate">
                  {layer.metric}
                </div>
              </div>
              {idx < layers.length - 1 && (
                <ArrowRight className="hidden lg:block w-3.5 h-3.5 text-slate-600 shrink-0 self-center -mx-1 z-10" />
              )}
            </div>
          );
        })}
      </div>
    </div>
  );
};
