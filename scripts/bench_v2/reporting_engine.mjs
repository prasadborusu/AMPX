/**
 * AMPX Benchmark V2.0 — Module 5: Scientific Reporting Engine
 *
 * - Computes sample standard deviation (n - 1 denominator).
 * - Computes paired differences (AMPX - STOCK) with 95% t-confidence intervals.
 * - Flags invalid trials where required sensors returned null.
 */

const T_CRIT_95 = {
  1: 12.706,
  2: 4.303,
  3: 3.182,
  4: 2.776,
  5: 2.571,
  6: 2.447,
  7: 2.365,
};

export function sampleStats(values) {
  const valid = values.filter((v) => v !== null && Number.isFinite(v));
  const n = valid.length;
  if (n === 0) return { n: 0, mean: null, sampleStd: null, ci95HalfWidth: null };
  const mean = valid.reduce((a, b) => a + b, 0) / n;
  if (n === 1) return { n: 1, mean: Number(mean.toFixed(4)), sampleStd: null, ci95HalfWidth: null };
  const variance = valid.reduce((a, b) => a + (b - mean) ** 2, 0) / (n - 1);
  const sampleStd = Math.sqrt(variance);
  const tCrit = T_CRIT_95[Math.min(7, n - 1)] ?? 2.262;
  const ci95HalfWidth = tCrit * (sampleStd / Math.sqrt(n));
  return {
    n,
    mean: Number(mean.toFixed(4)),
    sampleStd: Number(sampleStd.toFixed(4)),
    ci95HalfWidth: Number(ci95HalfWidth.toFixed(4)),
  };
}

export function buildPairedSummary(trials) {
  const validTrials = trials.filter((t) => t.valid);
  const energyDiffsMwh = validTrials.map((t) => t.ampx.totalEnergyMwh - t.baseline.totalEnergyMwh);
  const energySavedPcts = validTrials.map((t) => t.energySavedPct);
  const p95DiffsMs = validTrials
    .filter((t) => t.ampx.frames.totalLatency.p95Ms !== null && t.baseline.frames.totalLatency.p95Ms !== null)
    .map((t) => t.ampx.frames.totalLatency.p95Ms - t.baseline.frames.totalLatency.p95Ms);

  return {
    totalTrials: trials.length,
    validTrials: validTrials.length,
    pairedEnergyDeltaMwh: sampleStats(energyDiffsMwh),
    pairedEnergySavedPct: sampleStats(energySavedPcts),
    pairedP95LatencyDeltaMs: sampleStats(p95DiffsMs),
  };
}
