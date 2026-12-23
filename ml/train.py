"""
AMPX Layer 3: On-Device ML Training & Export Pipeline (PyTorch).

Trains a compact multi-head MLP (`AmpxPredictorNet`) on sliding-window
smartphone telemetry features to predict:
  1. CPU demand at t+1s, t+5s, t+10s
  2. GPU demand at t+1s, t+5s, t+10s
  3. Energy cost (normalized mW)
  4. Thermal spike probability P(soc_temp_future > 43.0C)
  5. Safe background deferrability score [0, 1]

Exports:
  - ml/artifacts/ampx_predictor.pt (PyTorch checkpoint)
  - ml/artifacts/ampx_model_weights.json (Portable weights + StandardScaler for TypeScript & C++ inference)
  - ml/artifacts/training_report.json (Held-out test MAE, RMSE, Thermal Accuracy)
"""

from __future__ import annotations

import json
from pathlib import Path
import numpy as np
import pandas as pd
import torch
import torch.nn as nn
from torch.utils.data import TensorDataset, DataLoader
from sklearn.preprocessing import StandardScaler
from sklearn.metrics import mean_absolute_error, root_mean_squared_error, accuracy_score

from generate_traces import build_dataset


FEATURE_NAMES = [
    "big_load",
    "little_load",
    "gpu_load",
    "ram_pressure",
    "soc_temp",
    "skin_temp",
    "power_mw_norm",
    "bg_queue_norm",
    "fg_priority",
    "network_norm",
    "contention_score",
    "cpu_ma5",
    "gpu_ma5",
    "cpu_delta",
    "gpu_delta",
    "temp_slope",
]

TARGET_NAMES = [
    "cpu_t1",
    "cpu_t5",
    "cpu_t10",
    "gpu_t1",
    "gpu_t5",
    "gpu_t10",
    "energy_next_norm",
    "thermal_spike_prob",
    "deferrability_score",
]


class AmpxPredictorNet(nn.Module):
    def __init__(self, in_dim: int = 16, hidden1: int = 48, hidden2: int = 32, out_dim: int = 9):
        super().__init__()
        self.net = nn.Sequential(
            nn.Linear(in_dim, hidden1),
            nn.ReLU(),
            nn.Linear(hidden1, hidden2),
            nn.ReLU(),
            nn.Linear(hidden2, out_dim),
        )

    def forward(self, x: torch.Tensor) -> torch.Tensor:
        raw = self.net(x)
        # All 9 targets are bounded in [0, 1]
        return torch.sigmoid(raw)


def engineer_features_and_targets(df: pd.DataFrame) -> tuple[np.ndarray, np.ndarray]:
    X_list = []
    Y_list = []

    for _, group in df.groupby(["scenario"], sort=False):
        g = group.reset_index(drop=True)
        n = len(g)
        cpu_total = 0.65 * g["big_load"].values + 0.35 * g["little_load"].values
        gpu = g["gpu_load"].values
        temp = g["soc_temp"].values

        for i in range(5, n - 10):
            cpu_ma5 = float(np.mean(cpu_total[i - 4 : i + 1]))
            gpu_ma5 = float(np.mean(gpu[i - 4 : i + 1]))
            cpu_delta = float(cpu_total[i] - cpu_total[i - 1])
            gpu_delta = float(gpu[i] - gpu[i - 1])
            temp_slope = float((temp[i] - temp[i - 4]) / 4.0)

            feat = [
                float(g.loc[i, "big_load"]),
                float(g.loc[i, "little_load"]),
                float(g.loc[i, "gpu_load"]),
                float(g.loc[i, "ram_pressure"]),
                float((g.loc[i, "soc_temp"] - 25.0) / 35.0),
                float((g.loc[i, "skin_temp"] - 24.0) / 26.0),
                float(g.loc[i, "power_mw"] / 7000.0),
                float(g.loc[i, "bg_queue_depth"] / 12.0),
                float(g.loc[i, "fg_priority"]),
                float(np.clip((-g.loc[i, "network_dbm"] - 60.0) / 60.0, 0.0, 1.0)),
                float(g.loc[i, "contention_score"]),
                cpu_ma5,
                gpu_ma5,
                cpu_delta,
                gpu_delta,
                temp_slope,
            ]

            future_max_temp = float(np.max(temp[i + 1 : i + 11]))
            thermal_spike = 1.0 if future_max_temp >= 43.0 or (temp_slope > 0.14 and temp[i] >= 40.5) else 0.0

            # Safe deferrability: high when bg_queue > 0 and foreground priority is high or contention/thermal is elevated
            has_bg = 1.0 if g.loc[i, "bg_queue_depth"] > 0 else 0.0
            defer_target = float(
                np.clip(
                    has_bg
                    * (
                        0.45 * g.loc[i, "contention_score"]
                        + 0.35 * np.clip((temp[i] - 36.0) / 10.0, 0.0, 1.0)
                        + 0.20 * (1.0 - (1.0 - g.loc[i, "fg_priority"]) * 0.5)
                    ),
                    0.0,
                    1.0,
                )
            )

            target = [
                float(np.clip(cpu_total[i + 1], 0.0, 1.0)),
                float(np.clip(cpu_total[i + 5], 0.0, 1.0)),
                float(np.clip(cpu_total[i + 10], 0.0, 1.0)),
                float(np.clip(gpu[i + 1], 0.0, 1.0)),
                float(np.clip(gpu[i + 5], 0.0, 1.0)),
                float(np.clip(gpu[i + 10], 0.0, 1.0)),
                float(np.clip(np.mean(g["power_mw"].values[i + 1 : i + 6]) / 7000.0, 0.0, 1.0)),
                thermal_spike,
                defer_target,
            ]
            X_list.append(feat)
            Y_list.append(target)

    return np.array(X_list, dtype=np.float32), np.array(Y_list, dtype=np.float32)


def train_and_export() -> None:
    torch.manual_seed(42)
    np.random.seed(42)

    artifacts_dir = Path(__file__).parent / "artifacts"
    df = build_dataset(artifacts_dir, traces_per_scenario=4, duration_s=360)
    X, Y = engineer_features_and_targets(df)

    # Train / test split (80 / 20)
    idx = np.random.permutation(len(X))
    split = int(0.8 * len(X))
    train_idx, test_idx = idx[:split], idx[split:]

    scaler = StandardScaler()
    X_train = scaler.fit_transform(X[train_idx]).astype(np.float32)
    X_test = scaler.transform(X[test_idx]).astype(np.float32)
    Y_train = Y[train_idx]
    Y_test = Y[test_idx]

    train_ds = TensorDataset(torch.from_numpy(X_train), torch.from_numpy(Y_train))
    train_loader = DataLoader(train_ds, batch_size=128, shuffle=True)

    model = AmpxPredictorNet(in_dim=len(FEATURE_NAMES), hidden1=48, hidden2=32, out_dim=len(TARGET_NAMES))
    optimizer = torch.optim.AdamW(model.parameters(), lr=3e-3, weight_decay=1e-4)
    mse = nn.MSELoss()
    bce = nn.BCELoss()

    epochs = 28
    for epoch in range(epochs):
        model.train()
        total_loss = 0.0
        for bx, by in train_loader:
            optimizer.zero_grad()
            pred = model(bx)
            reg_loss = mse(pred[:, :7], by[:, :7]) + mse(pred[:, 8], by[:, 8])
            therm_loss = bce(pred[:, 7], by[:, 7])
            loss = reg_loss + 0.35 * therm_loss
            loss.backward()
            optimizer.step()
            total_loss += float(loss.item()) * len(bx)
        if (epoch + 1) % 7 == 0:
            print(f"Epoch {epoch + 1:02d}/{epochs} | Loss: {total_loss / len(X_train):.5f}")

    model.eval()
    with torch.no_grad():
        preds = model(torch.from_numpy(X_test)).numpy()

    cpu_mae = float(mean_absolute_error(Y_test[:, 1], preds[:, 1]))
    cpu_rmse = float(root_mean_squared_error(Y_test[:, 1], preds[:, 1]))
    gpu_mae = float(mean_absolute_error(Y_test[:, 4], preds[:, 4]))
    energy_mae_mw = float(mean_absolute_error(Y_test[:, 6] * 7000.0, preds[:, 6] * 7000.0))
    thermal_acc = float(accuracy_score(Y_test[:, 7] > 0.5, preds[:, 7] > 0.5))

    report = {
        "model": "AmpxPredictorNet (MLP 16->48->32->9, ReLU + Sigmoid)",
        "samples_train": int(len(X_train)),
        "samples_test": int(len(X_test)),
        "metrics": {
            "cpu_t5_mae": round(cpu_mae, 4),
            "cpu_t5_rmse": round(cpu_rmse, 4),
            "gpu_t5_mae": round(gpu_mae, 4),
            "energy_mae_mw": round(energy_mae_mw, 2),
            "thermal_spike_accuracy": round(thermal_acc, 4),
        },
    }
    print("Evaluation Report:", json.dumps(report, indent=2))

    # Save PyTorch model
    torch.save(model.state_dict(), artifacts_dir / "ampx_predictor.pt")

    # Export portable JSON weights for live TypeScript & C++ inference
    layers = []
    for mod in model.net:
        if isinstance(mod, nn.Linear):
            layers.append(
                {
                    "weights": mod.weight.detach().numpy().tolist(),
                    "bias": mod.bias.detach().numpy().tolist(),
                }
            )

    exported = {
        "format": "ampx-mlp-v1",
        "feature_names": FEATURE_NAMES,
        "target_names": TARGET_NAMES,
        "scaler": {
            "mean": scaler.mean_.tolist(),
            "scale": scaler.scale_.tolist(),
        },
        "layers": layers,
        "evaluation": report,
    }
    weights_path = artifacts_dir / "ampx_model_weights.json"
    weights_path.write_text(json.dumps(exported))
    (artifacts_dir / "training_report.json").write_text(json.dumps(report, indent=2))

    # Also copy to src/ml/ so the Vite app bundles the real trained weights
    src_ml_dir = Path(__file__).parent.parent / "src" / "ml"
    src_ml_dir.mkdir(parents=True, exist_ok=True)
    (src_ml_dir / "ampx_model_weights.json").write_text(json.dumps(exported))
    print(f"Exported trained weights to {weights_path} and {src_ml_dir / 'ampx_model_weights.json'}")


if __name__ == "__main__":
    train_and_export()
