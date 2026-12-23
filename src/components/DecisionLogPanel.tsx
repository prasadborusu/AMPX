import React from "react";
import { PolicyDecision, ProcessWorkload } from "../core/types";

interface DecisionLogPanelProps {
  decisions: PolicyDecision[];
  processes: ProcessWorkload[];
}

export const DecisionLogPanel: React.FC<DecisionLogPanelProps> = ({
  decisions,
  processes,
}) => {
  const recent = [...decisions].reverse().slice(0, 18);

  const badgeStyle = (action: PolicyDecision["actionType"]) => {
    switch (action) {
      case "THERMAL_GUARDRAIL":
        return "bg-red-500/15 text-red-300 border-red-500/30";
      case "DEFER_BACKGROUND":
        return "bg-amber-500/15 text-amber-300 border-amber-500/30";
      case "BATCH_NETWORK":
        return "bg-purple-500/15 text-purple-300 border-purple-500/30";
      case "SHIFT_TO_LITTLE":
        return "bg-cyan-500/15 text-cyan-300 border-cyan-500/30";
      case "ADPF_BOOST":
        return "bg-emerald-500/15 text-emerald-300 border-emerald-500/30";
      default:
        return "bg-slate-700/30 text-slate-400 border-slate-700/50";
    }
  };

  return (
    <div className="grid grid-cols-1 lg:grid-cols-2 gap-3">
      {/* Decision Explainability Feed */}
      <div className="rounded-lg border border-slate-800/90 bg-[#0c1018] p-3 flex flex-col">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            Layer 4/5 Decision Log & Explainability
          </h3>
          <span className="text-[11px] font-mono text-slate-400">
            {decisions.length} ticks logged
          </span>
        </div>
        <div className="space-y-1.5 max-h-64 overflow-y-auto pr-1">
          {recent.length === 0 ? (
            <div className="text-xs text-slate-500 py-8 text-center font-mono">
              Start simulation to inspect real-time AMPX policy decisions...
            </div>
          ) : (
            recent.map((d) => (
              <div
                key={d.tick}
                className="rounded border border-slate-800/70 bg-[#080b11] px-2.5 py-1.5 text-[11px]"
              >
                <div className="flex items-center justify-between gap-2 mb-0.5">
                  <div className="flex items-center gap-2">
                    <span className="font-mono text-slate-500">t={d.tick}s</span>
                    <span
                      className={`px-1.5 py-0.5 rounded border text-[10px] font-mono font-semibold ${badgeStyle(
                        d.actionType
                      )}`}
                    >
                      {d.actionType}
                    </span>
                  </div>
                  <span className="font-mono text-[10px] text-slate-500">
                    ADPF {(d.adpfTargetWorkDurationNs / 1e6).toFixed(1)}ms
                  </span>
                </div>
                <p className="text-slate-300 leading-snug">{d.reason}</p>
              </div>
            ))
          )}
        </div>
      </div>

      {/* Active Process & Cluster Affinity Table */}
      <div className="rounded-lg border border-slate-800/90 bg-[#0c1018] p-3 flex flex-col">
        <div className="mb-2 flex items-center justify-between">
          <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200">
            Active Process Table (Layer 2 & Layer 5 Affinity)
          </h3>
          <span className="text-[11px] font-mono text-slate-400">
            {processes.length} processes
          </span>
        </div>
        <div className="overflow-x-auto max-h-64 overflow-y-auto">
          <table className="w-full text-left text-[11px] font-mono">
            <thead className="text-slate-400 border-b border-slate-800">
              <tr>
                <th className="py-1.5 pr-2">PID / Package</th>
                <th className="py-1.5 px-2">Class</th>
                <th className="py-1.5 px-2">Cluster</th>
                <th className="py-1.5 px-2">State</th>
                <th className="py-1.5 pl-2 text-right">Work</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/60">
              {processes.map((p) => {
                const pct = Math.round((p.completedWorkUnits / Math.max(1, p.totalWorkUnits)) * 100);
                return (
                  <tr key={p.pid} className="text-slate-300">
                    <td className="py-1.5 pr-2">
                      <div className="text-slate-200 font-semibold truncate max-w-[165px]">
                        {p.label}
                      </div>
                      <div className="text-[10px] text-slate-500">
                        {p.pid} · {p.pkg}
                      </div>
                    </td>
                    <td className="py-1.5 px-2 text-[10px]">
                      <span className="px-1.5 py-0.5 rounded bg-slate-800 text-slate-300">
                        {p.category.replace("FOREGROUND_", "FG_").replace("DEFERRABLE_", "DEF_")}
                      </span>
                    </td>
                    <td className="py-1.5 px-2">
                      <span
                        className={`px-1.5 py-0.5 rounded text-[10px] font-semibold ${
                          p.clusterAffinity === "BIG"
                            ? "bg-sky-500/20 text-sky-300"
                            : p.clusterAffinity === "LITTLE"
                              ? "bg-emerald-500/20 text-emerald-300"
                              : "bg-slate-700/50 text-slate-300"
                        }`}
                      >
                        {p.clusterAffinity}
                      </span>
                    </td>
                    <td className="py-1.5 px-2 text-[10px]">
                      {p.deferredRemainingS > 0 ? (
                        <span className="text-amber-400">DEFERRED ({p.deferredRemainingS}s)</span>
                      ) : (
                        <span className="text-emerald-400">ACTIVE</span>
                      )}
                    </td>
                    <td className="py-1.5 pl-2 text-right text-slate-300">{pct}%</td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};
