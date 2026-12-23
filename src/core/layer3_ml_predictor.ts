import modelWeights from "../ml/ampx_model_weights.json";
import { MlPrediction, TelemetryFrame, WorkloadAnalysis } from "./types";

interface ModelJson {
  format: string;
  feature_names: string[];
  target_names: string[];
  scaler: {
    mean: number[];
    scale: number[];
  };
  layers: Array<{
    weights: number[][];
    bias: number[];
  }>;
  evaluation: {
    model: string;
    samples_train: number;
    samples_test: number;
    metrics: Record<string, number>;
  };
}

const MODEL = modelWeights as ModelJson;

export const TRAINED_MODEL_METADATA = MODEL.evaluation;

/**
 * Layer 3: On-Device ML Prediction Engine.
 * Executes the exact forward-pass of the PyTorch-trained AmpxPredictorNet (16->48->32->9)
 * using exported weights and StandardScaler parameters.
 */
export class OnDeviceMlPredictor {
  private cpuHistory: number[] = [];
  private gpuHistory: number[] = [];
  private tempHistory: number[] = [];

  reset(): void {
    this.cpuHistory = [];
    this.gpuHistory = [];
    this.tempHistory = [];
  }

  predict(frame: TelemetryFrame, analysis: WorkloadAnalysis, biasCorrection = 0): MlPrediction {
    const t0 = performance.now();

    const cpuTotal = 0.65 * frame.cpuBig + 0.35 * frame.cpuLittle;
    this.cpuHistory.push(cpuTotal);
    this.gpuHistory.push(frame.gpuLoad);
    this.tempHistory.push(frame.socTempC);

    if (this.cpuHistory.length > 5) this.cpuHistory.shift();
    if (this.gpuHistory.length > 5) this.gpuHistory.shift();
    if (this.tempHistory.length > 5) this.tempHistory.shift();

    const cpuMa5 = mean(this.cpuHistory);
    const gpuMa5 = mean(this.gpuHistory);
    const cpuDelta =
      this.cpuHistory.length >= 2 ? this.cpuHistory[this.cpuHistory.length - 1] - this.cpuHistory[this.cpuHistory.length - 2] : 0;
    const gpuDelta =
      this.gpuHistory.length >= 2 ? this.gpuHistory[this.gpuHistory.length - 1] - this.gpuHistory[this.gpuHistory.length - 2] : 0;
    const tempSlope =
      this.tempHistory.length >= 2
        ? (this.tempHistory[this.tempHistory.length - 1] - this.tempHistory[0]) / Math.max(1, this.tempHistory.length - 1)
        : 0;

    // Exact 16-feature vector matching ml/train.py FEATURE_NAMES
    const rawFeatures = [
      frame.cpuBig,
      frame.cpuLittle,
      frame.gpuLoad,
      frame.ramPressure,
      (frame.socTempC - 25.0) / 35.0,
      (frame.skinTempC - 24.0) / 26.0,
      frame.powerMw / 7000.0,
      analysis.bgQueueDepth / 12.0,
      analysis.foregroundPriority,
      clamp((-frame.networkDbm - 60.0) / 60.0, 0, 1),
      analysis.contention.severity,
      cpuMa5,
      gpuMa5,
      cpuDelta,
      gpuDelta,
      tempSlope,
    ];

    // StandardScaler transform
    let x = rawFeatures.map((v, i) => (v - MODEL.scaler.mean[i]) / (MODEL.scaler.scale[i] || 1));

    // Forward pass through Linear -> ReLU -> Linear -> ReLU -> Linear -> Sigmoid
    for (let l = 0; l < MODEL.layers.length; l++) {
      const layer = MODEL.layers[l];
      const out = new Array<number>(layer.bias.length);
      const isLast = l === MODEL.layers.length - 1;
      for (let r = 0; r < layer.weights.length; r++) {
        let sum = layer.bias[r];
        const wRow = layer.weights[r];
        for (let c = 0; c < wRow.length; c++) {
          sum += wRow[c] * x[c];
        }
        out[r] = isLast ? sigmoid(sum) : Math.max(0, sum);
      }
      x = out;
    }

    const inferenceLatencyMs = Math.max(0.03, performance.now() - t0);

    return {
      cpuT1: clamp(x[0] + biasCorrection, 0, 1),
      cpuT5: clamp(x[1] + biasCorrection, 0, 1),
      cpuT10: clamp(x[2] + biasCorrection, 0, 1),
      gpuT1: clamp(x[3], 0, 1),
      gpuT5: clamp(x[4], 0, 1),
      gpuT10: clamp(x[5], 0, 1),
      predictedPowerMw: clamp(x[6] * 7000.0, 150, 7200),
      thermalSpikeProb: clamp(x[7], 0, 1),
      deferrabilityScore: clamp(x[8], 0, 1),
      inferenceLatencyMs,
    };
  }
}

function mean(arr: number[]): number {
  if (arr.length === 0) return 0;
  let s = 0;
  for (const v of arr) s += v;
  return s / arr.length;
}

function sigmoid(z: number): number {
  return 1 / (1 + Math.exp(-Math.max(-20, Math.min(20, z))));
}

function clamp(v: number, lo: number, hi: number): number {
  return Math.max(lo, Math.min(hi, v));
}
