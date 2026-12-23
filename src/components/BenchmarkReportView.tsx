import React, { useState } from "react";
import { Download, Play, CheckCircle2, Flame, Zap, Gauge } from "lucide-react";
import { SCENARIOS } from "../core/scenarios";
import { runAbBenchmark } from "../core/simulator";
import { BenchmarkComparison, ScenarioConfig } from "../core/types";

interface BenchmarkReportViewProps {
  initialScenario: ScenarioConfig;
}

export const BenchmarkReportView: React.FC<BenchmarkReportViewProps> = ({
  initialScenario,
}) => {
  const [selectedId, setSelectedId] = useState(initialScenario.id);
  const [report, setReport] = useState<BenchmarkComparison>(() =>
    runAbBenchmark(initialScenario)
  );

  const handleRun = (scId: string) => {
    const sc = SCENARIOS.find((s) => s.id === scId) ?? SCENARIOS[0];
    setSelectedId(sc.id);
    setReport(runAbBenchmark(sc));
  };

  const exportJson = () => {
    const payload = {
      scenario: report.scenario,
      timestampIso: report.timestampIso,
      summary: {
        energySavedMwh: Number(report.energySavedMwh.toFixed(3)),
        energySavedPct: Number(report.energySavedPct.toFixed(2)),
        p95LatencyDeltaMs: Number(report.p95LatencyDeltaMs.toFixed(2)),
        peakTempDeltaC: Number(report.peakTempDeltaC.toFixed(2)),
        throttleTimeSavedS: report.throttleTimeSavedS,
      },
      baseline: report.baseline,
      ampx: report.ampx,
    };
    downloadFile(
      `ampx-benchmark-${report.scenario.id}.json`,
      JSON.stringify(payload, null, 2),
      "application/json"
    );
  };

  const exportCsv = () => {
    const rows = [
      ["Metric", "Baseline", "AMPX", "Delta"],
      [
        "Total Energy (mWh)",
        report.baseline.totalEnergyMwh.toFixed(2),
        report.ampx.totalEnergyMwh.toFixed(2),
        `-${report.energySavedPct.toFixed(2)}%`,
      ],
      [
        "Average Power (mW)",
        report.baseline.avgPowerMw.toFixed(1),
        report.ampx.avgPowerMw.toFixed(1),
        (report.ampx.avgPowerMw - report.baseline.avgPowerMw).toFixed(1),
      ],
      [
        "Frame Latency p50 (ms)",
        report.baseline.frameLatencyP50Ms.toFixed(2),
        report.ampx.frameLatencyP50Ms.toFixed(2),
        (report.ampx.frameLatencyP50Ms - report.baseline.frameLatencyP50Ms).toFixed(2),
      ],
      [
        "Frame Latency p95 (ms)",
        report.baseline.frameLatencyP95Ms.toFixed(2),
        report.ampx.frameLatencyP95Ms.toFixed(2),
        report.p95LatencyDeltaMs.toFixed(2),
      ],
      [
        "Frame Latency p99 (ms)",
        report.baseline.frameLatencyP99Ms.toFixed(2),
        report.ampx.frameLatencyP99Ms.toFixed(2),
        (report.ampx.frameLatencyP99Ms - report.baseline.frameLatencyP99Ms).toFixed(2),
      ],
      [
        "Frame Drop Rate (%)",
        report.baseline.frameDropRatePct.toFixed(2),
        report.ampx.frameDropRatePct.toFixed(2),
        (report.ampx.frameDropRatePct - report.baseline.frameDropRatePct).toFixed(2),
      ],
      [
        "Peak SoC Temp (C)",
        report.baseline.peakSocTempC.toFixed(2),
        report.ampx.peakSocTempC.toFixed(2),
        report.peakTempDeltaC.toFixed(2),
      ],
      [
        "Thermal Throttle Time (s)",
        String(report.baseline.thermalThrottleSeconds),
        String(report.ampx.thermalThrottleSeconds),
        `-${report.throttleTimeSavedS}s`,
      ],
      [
        "Background Completion (%)",
        report.baseline.bgCompletionRatePct.toFixed(1),
        report.ampx.bgCompletionRatePct.toFixed(1),
        (report.ampx.bgCompletionRatePct - report.baseline.bgCompletionRatePct).toFixed(1),
      ],
    ];
    const csv = rows.map((r) => r.join(",")).join("\n");
    downloadFile(`ampx-benchmark-${report.scenario.id}.csv`, csv, "text/csv");
  };

  return (
    <div className="space-y-4">
      {/* Controls */}
      <div className="rounded-lg border border-slate-800/90 bg-[#0c1018] p-3 flex flex-wrap items-center justify-between gap-3">
        <div className="flex flex-wrap items-center gap-2">
          <span className="text-xs font-semibold uppercase tracking-wider text-slate-400 mr-1">
            A/B Trace Suite:
          </span>
          {SCENARIOS.map((sc) => (
            <button
              key={sc.id}
              onClick={() => handleRun(sc.id)}
              className={`px-3 py-1.5 rounded text-xs font-medium transition-colors border ${
                selectedId === sc.id
                  ? "bg-cyan-500/15 border-cyan-500/50 text-cyan-300"
                  : "bg-slate-900 border-slate-800 text-slate-400 hover:text-slate-200"
              }`}
            >
              {sc.name}
            </button>
          ))}
        </div>

        <div className="flex items-center gap-2">
          <button
            onClick={() => handleRun(selectedId)}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded bg-emerald-600 hover:bg-emerald-500 text-xs font-semibold text-white transition-colors"
          >
            <Play className="w-3.5 h-3.5" /> Re-Run A/B
          </button>
          <button
            onClick={exportJson}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs font-medium text-slate-200"
          >
            <Download className="w-3.5 h-3.5" /> JSON
          </button>
          <button
            onClick={exportCsv}
            className="inline-flex items-center gap-1.5 px-3 py-1.5 rounded border border-slate-700 bg-slate-900 hover:bg-slate-800 text-xs font-medium text-slate-200"
          >
            <Download className="w-3.5 h-3.5" /> CSV
          </button>
        </div>
      </div>

      {/* Hero Delta Cards */}
      <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-4 gap-3">
        <div className="rounded-lg border border-emerald-500/30 bg-emerald-950/15 p-3.5">
          <div className="flex items-center justify-between text-emerald-400 text-xs font-semibold uppercase">
            <span>Energy Saved</span>
            <Zap className="w-4 h-4" />
          </div>
          <div className="mt-1.5 text-2xl font-mono font-bold text-white">
            {report.energySavedPct.toFixed(1)}%
          </div>
          <div className="text-xs font-mono text-emerald-300/80 mt-0.5">
            -{report.energySavedMwh.toFixed(2)} mWh ({report.ampx.totalEnergyMwh.toFixed(1)} vs {report.baseline.totalEnergyMwh.toFixed(1)} mWh)
          </div>
        </div>

        <div className="rounded-lg border border-cyan-500/30 bg-cyan-950/15 p-3.5">
          <div className="flex items-center justify-between text-cyan-400 text-xs font-semibold uppercase">
            <span>p95 Frame Latency</span>
            <Gauge className="w-4 h-4" />
          </div>
          <div className="mt-1.5 text-2xl font-mono font-bold text-white">
            {report.ampx.frameLatencyP95Ms.toFixed(1)} ms
          </div>
          <div className="text-xs font-mono text-cyan-300/80 mt-0.5">
            {report.p95LatencyDeltaMs <= 0 ? "" : "+"}
            {report.p95LatencyDeltaMs.toFixed(2)} ms vs Baseline ({report.baseline.frameLatencyP95Ms.toFixed(1)} ms)
          </div>
        </div>

        <div className="rounded-lg border border-orange-500/30 bg-orange-950/15 p-3.5">
          <div className="flex items-center justify-between text-orange-400 text-xs font-semibold uppercase">
            <span>Peak SoC / Throttle</span>
            <Flame className="w-4 h-4" />
          </div>
          <div className="mt-1.5 text-2xl font-mono font-bold text-white">
            {report.ampx.peakSocTempC.toFixed(1)}°C
          </div>
          <div className="text-xs font-mono text-orange-300/80 mt-0.5">
            Throttle: {report.ampx.thermalThrottleSeconds}s vs {report.baseline.thermalThrottleSeconds}s Baseline
          </div>
        </div>

        <div className="rounded-lg border border-purple-500/30 bg-purple-950/15 p-3.5">
          <div className="flex items-center justify-between text-purple-400 text-xs font-semibold uppercase">
            <span>BG Task Completion</span>
            <CheckCircle2 className="w-4 h-4" />
          </div>
          <div className="mt-1.5 text-2xl font-mono font-bold text-white">
            {report.ampx.bgCompletionRatePct.toFixed(1)}%
          </div>
          <div className="text-xs font-mono text-purple-300/80 mt-0.5">
            {report.ampx.totalBgUnitsCompleted}/{report.ampx.totalBgUnitsScheduled} deferred units completed
          </div>
        </div>
      </div>

      {/* Detailed Comparison Table */}
      <div className="rounded-lg border border-slate-800/90 bg-[#0c1018] p-4">
        <h3 className="text-xs font-semibold uppercase tracking-wider text-slate-200 mb-3">
          Side-by-Side Execution Metrics ({report.scenario.durationS}s Identical Seeded Trace)
        </h3>
        <div className="overflow-x-auto">
          <table className="w-full text-left text-xs font-mono">
            <thead className="border-b border-slate-800 text-slate-400">
              <tr>
                <th className="py-2 pr-4">Metric</th>
                <th className="py-2 px-4">Baseline (Reactive Android)</th>
                <th className="py-2 px-4 text-cyan-300">AMPX (6-Layer Predictive)</th>
                <th className="py-2 pl-4 text-right">Delta / Improvement</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-slate-800/70 text-slate-200">
              <tr>
                <td className="py-2 pr-4 text-slate-400">Total Energy Consumed</td>
                <td className="py-2 px-4">{report.baseline.totalEnergyMwh.toFixed(2)} mWh</td>
                <td className="py-2 px-4 text-cyan-300 font-semibold">{report.ampx.totalEnergyMwh.toFixed(2)} mWh</td>
                <td className="py-2 pl-4 text-right text-emerald-400">-{report.energySavedPct.toFixed(2)}%</td>
              </tr>
              <tr>
                <td className="py-2 pr-4 text-slate-400">Average Power Draw</td>
                <td className="py-2 px-4">{report.baseline.avgPowerMw.toFixed(0)} mW</td>
                <td className="py-2 px-4 text-cyan-300 font-semibold">{report.ampx.avgPowerMw.toFixed(0)} mW</td>
                <td className="py-2 pl-4 text-right text-emerald-400">
                  {(report.ampx.avgPowerMw - report.baseline.avgPowerMw).toFixed(0)} mW
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-4 text-slate-400">Frame Latency (p50 / p95 / p99)</td>
                <td className="py-2 px-4">
                  {report.baseline.frameLatencyP50Ms.toFixed(1)} / {report.baseline.frameLatencyP95Ms.toFixed(1)} /{" "}
                  {report.baseline.frameLatencyP99Ms.toFixed(1)} ms
                </td>
                <td className="py-2 px-4 text-cyan-300 font-semibold">
                  {report.ampx.frameLatencyP50Ms.toFixed(1)} / {report.ampx.frameLatencyP95Ms.toFixed(1)} /{" "}
                  {report.ampx.frameLatencyP99Ms.toFixed(1)} ms
                </td>
                <td className="py-2 pl-4 text-right text-emerald-400">
                  {report.p95LatencyDeltaMs.toFixed(2)} ms (p95)
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-4 text-slate-400">Frame Drop Rate</td>
                <td className="py-2 px-4">{report.baseline.frameDropRatePct.toFixed(2)}%</td>
                <td className="py-2 px-4 text-cyan-300 font-semibold">{report.ampx.frameDropRatePct.toFixed(2)}%</td>
                <td className="py-2 pl-4 text-right text-emerald-400">
                  {(report.ampx.frameDropRatePct - report.baseline.frameDropRatePct).toFixed(2)}%
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-4 text-slate-400">Peak SoC Temperature</td>
                <td className="py-2 px-4">{report.baseline.peakSocTempC.toFixed(2)}°C</td>
                <td className="py-2 px-4 text-cyan-300 font-semibold">{report.ampx.peakSocTempC.toFixed(2)}°C</td>
                <td className="py-2 pl-4 text-right text-emerald-400">
                  {report.peakTempDeltaC.toFixed(2)}°C
                </td>
              </tr>
              <tr>
                <td className="py-2 pr-4 text-slate-400">Time Spent Thermal Throttling</td>
                <td className="py-2 px-4">{report.baseline.thermalThrottleSeconds}s</td>
                <td className="py-2 px-4 text-cyan-300 font-semibold">{report.ampx.thermalThrottleSeconds}s</td>
                <td className="py-2 pl-4 text-right text-emerald-400">-{report.throttleTimeSavedS}s</td>
              </tr>
              <tr>
                <td className="py-2 pr-4 text-slate-400">Background Task Completion Rate</td>
                <td className="py-2 px-4">{report.baseline.bgCompletionRatePct.toFixed(1)}%</td>
                <td className="py-2 px-4 text-cyan-300 font-semibold">{report.ampx.bgCompletionRatePct.toFixed(1)}%</td>
                <td className="py-2 pl-4 text-right text-slate-300">Safe Catch-Up</td>
              </tr>
            </tbody>
          </table>
        </div>
      </div>
    </div>
  );
};

function downloadFile(filename: string, content: string, mime: string) {
  const blob = new Blob([content], { type: mime });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  a.click();
  URL.revokeObjectURL(url);
}
