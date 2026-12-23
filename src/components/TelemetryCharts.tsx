import React from "react";
import { SimulationStepResult } from "../core/types";

interface SeriesConfig {
  label: string;
  color: string;
  dashed?: boolean;
  getValue: (step: SimulationStepResult) => number;
}

interface MiniChartProps {
  title: string;
  unit: string;
  data: SimulationStepResult[];
  baselineData?: SimulationStepResult[];
  series: SeriesConfig[];
  baselineSeries?: SeriesConfig;
  minY: number;
  maxY: number;
  thresholdY?: number;
  thresholdLabel?: string;
}

const MultiLineChart: React.FC<MiniChartProps> = ({
  title,
  unit,
  data,
  baselineData,
  series,
  baselineSeries,
  minY,
  maxY,
  thresholdY,
  thresholdLabel,
}) => {
  const width = 520;
  const height = 155;
  const padL = 38;
  const padR = 12;
  const padT = 14;
  const padB = 20;
  const plotW = width - padL - padR;
  const plotH = height - padT - padB;

  const slice = data.slice(-90);
  const baseSlice = baselineData ? baselineData.slice(-90) : [];

  const toX = (idx: number, len: number) =>
    padL + (len <= 1 ? plotW : (idx / (len - 1)) * plotW);
  const toY = (val: number) => {
    const norm = (val - minY) / Math.max(1e-6, maxY - minY);
    return padT + plotH - Math.max(0, Math.min(1, norm)) * plotH;
  };

  const buildPath = (items: SimulationStepResult[], fn: (s: SimulationStepResult) => number) => {
    if (items.length === 0) return "";
    return items
      .map((s, i) => `${i === 0 ? "M" : "L"}${toX(i, items.length).toFixed(1)},${toY(fn(s)).toFixed(1)}`)
      .join(" ");
  };

  const latest = slice[slice.length - 1];

  return (
    <div className="rounded-lg border border-slate-800/90 bg-[#0c1018] p-3">
      <div className="mb-2 flex flex-wrap items-center justify-between gap-2">
        <span className="text-xs font-semibold tracking-wide text-slate-200 uppercase">
          {title}
        </span>
        <div className="flex flex-wrap items-center gap-3 text-[11px] font-mono">
          {series.map((s) => (
            <span key={s.label} className="flex items-center gap-1.5 text-slate-300">
              <span
                className="inline-block h-2 w-2 rounded-full"
                style={{ backgroundColor: s.color }}
              />
              {s.label}:{" "}
              <span className="text-white font-semibold">
                {latest ? s.getValue(latest).toFixed(unit === "mW" ? 0 : 1) : "—"}
                {unit}
              </span>
            </span>
          ))}
          {baselineSeries && baseSlice.length > 0 && (
            <span className="flex items-center gap-1.5 text-slate-400">
              <span
                className="inline-block h-0.5 w-3"
                style={{ backgroundColor: baselineSeries.color }}
              />
              {baselineSeries.label}
            </span>
          )}
        </div>
      </div>

      <svg viewBox={`0 0 ${width} ${height}`} className="w-full h-36 overflow-visible">
        {/* Horizontal grid */}
        {[0, 0.25, 0.5, 0.75, 1].map((frac) => {
          const val = minY + frac * (maxY - minY);
          const y = toY(val);
          return (
            <g key={frac}>
              <line
                x1={padL}
                y1={y}
                x2={width - padR}
                y2={y}
                stroke="#1e293b"
                strokeWidth="1"
                strokeDasharray="2 3"
              />
              <text
                x={padL - 6}
                y={y + 3}
                textAnchor="end"
                className="fill-slate-500 text-[9px] font-mono"
              >
                {val.toFixed(0)}
              </text>
            </g>
          );
        })}

        {/* Threshold line */}
        {thresholdY !== undefined && (
          <g>
            <line
              x1={padL}
              y1={toY(thresholdY)}
              x2={width - padR}
              y2={toY(thresholdY)}
              stroke="#ef4444"
              strokeWidth="1"
              strokeDasharray="4 3"
            />
            {thresholdLabel && (
              <text
                x={width - padR - 4}
                y={toY(thresholdY) - 4}
                textAnchor="end"
                className="fill-red-400 text-[9px] font-mono"
              >
                {thresholdLabel}
              </text>
            )}
          </g>
        )}

        {/* Baseline comparison */}
        {baselineSeries && baseSlice.length > 1 && (
          <path
            d={buildPath(baseSlice, baselineSeries.getValue)}
            fill="none"
            stroke={baselineSeries.color}
            strokeWidth="1.5"
            strokeDasharray="3 3"
            opacity={0.75}
          />
        )}

        {/* Primary series */}
        {series.map((s) =>
          slice.length > 1 ? (
            <path
              key={s.label}
              d={buildPath(slice, s.getValue)}
              fill="none"
              stroke={s.color}
              strokeWidth={s.dashed ? "1.6" : "2"}
              strokeDasharray={s.dashed ? "4 3" : undefined}
            />
          ) : null
        )}
      </svg>
    </div>
  );
};

interface TelemetryChartsProps {
  ampxTrace: SimulationStepResult[];
  baselineTrace: SimulationStepResult[];
}

export const TelemetryCharts: React.FC<TelemetryChartsProps> = ({
  ampxTrace,
  baselineTrace,
}) => {
  return (
    <div className="grid grid-cols-1 xl:grid-cols-2 gap-3">
      <MultiLineChart
        title="CPU Clusters (big.LITTLE) & ML t+5s Forecast"
        unit="%"
        data={ampxTrace}
        minY={0}
        maxY={100}
        series={[
          {
            label: "big",
            color: "#38bdf8",
            getValue: (s) => s.telemetry.cpuBig * 100,
          },
          {
            label: "LITTLE",
            color: "#34d399",
            getValue: (s) => s.telemetry.cpuLittle * 100,
          },
          {
            label: "ML Pred(t+5s)",
            color: "#f59e0b",
            dashed: true,
            getValue: (s) => s.prediction.cpuT5 * 100,
          },
        ]}
      />

      <MultiLineChart
        title="GPU Utilization & ML t+5s Forecast"
        unit="%"
        data={ampxTrace}
        minY={0}
        maxY={100}
        series={[
          {
            label: "GPU Load",
            color: "#a78bfa",
            getValue: (s) => s.telemetry.gpuLoad * 100,
          },
          {
            label: "ML GPU(t+5s)",
            color: "#f472b6",
            dashed: true,
            getValue: (s) => s.prediction.gpuT5 * 100,
          },
        ]}
      />

      <MultiLineChart
        title="SoC / Skin Thermal Dynamics (vs Baseline)"
        unit="°C"
        data={ampxTrace}
        baselineData={baselineTrace}
        minY={25}
        maxY={50}
        thresholdY={43.5}
        thresholdLabel="Throttle 43.5°C"
        series={[
          {
            label: "AMPX SoC",
            color: "#fb923c",
            getValue: (s) => s.telemetry.socTempC,
          },
          {
            label: "Skin",
            color: "#94a3b8",
            getValue: (s) => s.telemetry.skinTempC,
          },
        ]}
        baselineSeries={{
          label: "Baseline SoC",
          color: "#ef4444",
          getValue: (s) => s.telemetry.socTempC,
        }}
      />

      <MultiLineChart
        title="Instantaneous Power Draw & ML Energy Forecast"
        unit="mW"
        data={ampxTrace}
        baselineData={baselineTrace}
        minY={0}
        maxY={6500}
        series={[
          {
            label: "AMPX Power",
            color: "#22d3ee",
            getValue: (s) => s.telemetry.powerMw,
          },
          {
            label: "ML Est",
            color: "#facc15",
            dashed: true,
            getValue: (s) => s.prediction.predictedPowerMw,
          },
        ]}
        baselineSeries={{
          label: "Baseline Power",
          color: "#f87171",
          getValue: (s) => s.telemetry.powerMw,
        }}
      />
    </div>
  );
};
