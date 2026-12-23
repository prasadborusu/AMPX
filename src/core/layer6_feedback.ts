import { FeedbackMetrics, MlPrediction, PolicyWeights, TelemetryFrame } from "./types";

interface PendingPrediction {
  targetTickT1: number;
  targetTickT5: number;
  cpuT1: number;
  cpuT5: number;
  gpuT5: number;
  thermalSpikeProb: number;
  evaluatedT1: boolean;
  evaluatedT5: boolean;
}

/**
 * Layer 6: Feedback & Online Learning Loop.
 * Tracks predicted vs. actual CPU/GPU/thermal outcomes, computes rolling MAE & RMSE,
 * and dynamically adapts policy optimizer weights + online prediction bias correction.
 */
export class OnlineFeedbackEngine {
  private pending: PendingPrediction[] = [];
  private cpuErrorsT5: number[] = [];
  private gpuErrorsT5: number[] = [];
  private thermalBriers: number[] = [];
  private biasCorrection = 0;
  private weights: PolicyWeights = {
    wLatency: 0.42,
    wEnergy: 0.30,
    wThermal: 0.28,
  };
  private lastAdjustmentNote = "Initialized nominal multi-objective weights (0.42 / 0.30 / 0.28).";

  reset(): void {
    this.pending = [];
    this.cpuErrorsT5 = [];
    this.gpuErrorsT5 = [];
    this.thermalBriers = [];
    this.biasCorrection = 0;
    this.weights = { wLatency: 0.42, wEnergy: 0.30, wThermal: 0.28 };
    this.lastAdjustmentNote = "Initialized nominal multi-objective weights (0.42 / 0.30 / 0.28).";
  }

  getWeights(): PolicyWeights {
    return { ...this.weights };
  }

  getBiasCorrection(): number {
    return this.biasCorrection;
  }

  update(frame: TelemetryFrame, prediction: MlPrediction): FeedbackMetrics {
    const t0 = performance.now();
    const actualCpu = 0.65 * frame.cpuBig + 0.35 * frame.cpuLittle;

    this.pending.push({
      targetTickT1: frame.tick + 1,
      targetTickT5: frame.tick + 5,
      cpuT1: prediction.cpuT1,
      cpuT5: prediction.cpuT5,
      gpuT5: prediction.gpuT5,
      thermalSpikeProb: prediction.thermalSpikeProb,
      evaluatedT1: false,
      evaluatedT5: false,
    });

    for (const item of this.pending) {
      if (!item.evaluatedT1 && frame.tick >= item.targetTickT1) {
        item.evaluatedT1 = true;
        const err = actualCpu - item.cpuT1;
        // Exponential moving average bias correction (bounded)
        this.biasCorrection = clamp(this.biasCorrection + 0.04 * err, -0.08, 0.08);
      }
      if (!item.evaluatedT5 && frame.tick >= item.targetTickT5) {
        item.evaluatedT5 = true;
        this.cpuErrorsT5.push(actualCpu - item.cpuT5);
        this.gpuErrorsT5.push(frame.gpuLoad - item.gpuT5);
        const actualSpike = frame.socTempC >= 43.0 ? 1 : 0;
        this.thermalBriers.push(Math.pow(item.thermalSpikeProb - actualSpike, 2));

        if (this.cpuErrorsT5.length > 60) this.cpuErrorsT5.shift();
        if (this.gpuErrorsT5.length > 60) this.gpuErrorsT5.shift();
        if (this.thermalBriers.length > 60) this.thermalBriers.shift();
      }
    }

    // Prune fully evaluated items
    this.pending = this.pending.filter((p) => !p.evaluatedT5);

    // Online policy weight adaptation based on observed frame drops vs thermal stress
    if (frame.tick > 0 && frame.tick % 15 === 0) {
      if (frame.socTempC >= 42.2) {
        this.weights.wThermal = clamp(this.weights.wThermal + 0.03, 0.20, 0.50);
        this.weights.wEnergy = clamp(this.weights.wEnergy + 0.01, 0.20, 0.45);
        this.weights.wLatency = clamp(1.0 - this.weights.wThermal - this.weights.wEnergy, 0.25, 0.60);
        this.lastAdjustmentNote = `Elevated SoC (${frame.socTempC.toFixed(1)}°C) -> boosted wThermal to ${this.weights.wThermal.toFixed(2)}.`;
      } else if (frame.frameDropped) {
        this.weights.wLatency = clamp(this.weights.wLatency + 0.03, 0.30, 0.60);
        this.weights.wThermal = clamp(this.weights.wThermal - 0.015, 0.18, 0.45);
        this.weights.wEnergy = clamp(1.0 - this.weights.wLatency - this.weights.wThermal, 0.18, 0.40);
        this.lastAdjustmentNote = `Frame drop detected -> boosted wLatency to ${this.weights.wLatency.toFixed(2)}.`;
      }
    }

    const cpuMaeT5 = mae(this.cpuErrorsT5);
    const cpuRmseT5 = rmse(this.cpuErrorsT5);
    const gpuMaeT5 = mae(this.gpuErrorsT5);
    const thermalBrier = mean(this.thermalBriers);

    return {
      samplesEvaluated: this.cpuErrorsT5.length,
      cpuMaeT5,
      cpuRmseT5,
      gpuMaeT5,
      thermalBrier,
      onlineBiasCorrection: this.biasCorrection,
      weights: { ...this.weights },
      lastAdjustmentNote: this.lastAdjustmentNote,
      latencyMs: Math.max(0.02, performance.now() - t0),
    };
  }
}

function mae(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((acc, v) => acc + Math.abs(v), 0) / arr.length;
}

function rmse(arr: number[]): number {
  if (arr.length === 0) return 0;
  return Math.sqrt(arr.reduce((acc, v) => acc + v * v, 0) / arr.length);
}

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  return arr.reduce((acc, v) => acc + v, 0) / arr.length;
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
