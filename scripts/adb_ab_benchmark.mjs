/**
 * AMPX Benchmark V2.0 — Scientific Hardware Validation CLI
 *
 * Orchestrates the 5 independent V2 modules:
 *   1. battery_engine.mjs (source-aware units, trapezoidal timestamp integration)
 *   2. frame_engine.mjs (refresh-rate-aware jank, latency/render/interval separation)
 *   3. thermal_engine.mjs (multi-zone SoC + battery parity, cpufreq logging)
 *   4. experiment_controller.mjs (AB/BA trials, try/finally bucket restoration, live AMPX MLP loop)
 *   5. reporting_engine.mjs (sample std dev, paired 95% CI, raw JSON output)
 *
 * Usage:
 *   node scripts/adb_ab_benchmark.mjs --pkg com.google.android.youtube --duration 60 --runs 5 --current-unit auto
 */

import { exec } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";

// Ensure Android SDK platform-tools is on PATH if installed in default location
const sdkPlatformTools = path.join(os.homedir(), "AppData", "Local", "Android", "Sdk", "platform-tools");
if (fs.existsSync(sdkPlatformTools) && !(process.env.PATH || "").includes(sdkPlatformTools)) {
  process.env.PATH = `${sdkPlatformTools}${path.delimiter}${process.env.PATH || ""}`;
}

import { checkPowerConditions } from "./bench_v2/battery_engine.mjs";
import { detectDisplayRefreshHz } from "./bench_v2/frame_engine.mjs";
import {
  DEFAULT_BG_PACKAGES,
  runControlledPhase,
  waitForStrictThermalParity,
} from "./bench_v2/experiment_controller.mjs";
import { buildPairedSummary } from "./bench_v2/reporting_engine.mjs";

const execAsync = promisify(exec);

function parseArgs() {
  const args = process.argv.slice(2);
  let pkg = "com.android.settings";
  let durationS = 60;
  let runs = 5;
  let currentUnit = "auto";
  let bgPkgs = DEFAULT_BG_PACKAGES;

  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--pkg" && args[i + 1]) pkg = args[++i];
    if (args[i] === "--duration" && args[i + 1]) durationS = Math.max(15, Number(args[++i]) || 60);
    if (args[i] === "--runs" && args[i + 1]) runs = Math.max(1, Math.min(9, Number(args[++i]) || 5));
    if (args[i] === "--current-unit" && args[i + 1]) currentUnit = args[++i];
    if (args[i] === "--bg-pkgs" && args[i + 1]) bgPkgs = args[++i].split(",").map((s) => s.trim()).filter(Boolean);
  }
  return { pkg, durationS, runs, currentUnit, bgPkgs };
}

async function getConnectedDevice() {
  const { stdout } = await execAsync("adb devices");
  const lines = stdout.split(/\r?\n/).filter((l) => l.endsWith("\tdevice"));
  if (lines.length === 0) {
    throw new Error("No ADB Android device detected. Enable USB Debugging and run `adb devices`.");
  }
  return lines[0].split("\t")[0];
}

async function main() {
  const { pkg, durationS, runs, currentUnit, bgPkgs } = parseArgs();
  const serial = await getConnectedDevice();
  const powerCond = await checkPowerConditions(serial);
  const display = await detectDisplayRefreshHz(serial);

  console.log(`Device: ${serial} | Display: ${display.refreshHz}Hz (deadline ${display.deadlineMs}ms)`);
  if (powerCond.usbPowered) {
    console.warn("[WARN] USB/AC power detected. Unplug USB and use Wi-Fi ADB for valid battery mWh.");
  }

  const trials = [];
  for (let r = 1; r <= runs; r++) {
    const order = r % 2 === 1 ? ["STOCK_ANDROID", "AMPX"] : ["AMPX", "STOCK_ANDROID"];
    console.log(`\n=== Trial ${r}/${runs} (${order.join(" -> ")}) ===`);

    const first = await runControlledPhase(serial, pkg, bgPkgs, durationS, order[0], display.deadlineMs, currentUnit);
    const parity = await waitForStrictThermalParity(serial, first.startBatTempC, first.startSocTempC);
    const second = await runControlledPhase(serial, pkg, bgPkgs, durationS, order[1], display.deadlineMs, currentUnit);

    const baseline = order[0] === "STOCK_ANDROID" ? first : second;
    const ampx = order[0] === "AMPX" ? first : second;

    const valid = baseline.valid && ampx.valid && parity.verified;
    const energySavedPct =
      valid && baseline.totalEnergyMwh > 0
        ? Number((((baseline.totalEnergyMwh - ampx.totalEnergyMwh) / baseline.totalEnergyMwh) * 100).toFixed(3))
        : null;

    trials.push({
      trial: r,
      order: order.join("->"),
      thermalParityVerified: parity.verified,
      valid,
      baseline,
      ampx,
      energySavedPct,
    });
  }

  const summary = buildPairedSummary(trials);
  const report = {
    schema: "ampx-hardware-benchmark-v2",
    deviceSerial: serial,
    foregroundPackage: pkg,
    targetBgPackages: bgPkgs,
    display,
    conditions: powerCond,
    timestampIso: new Date().toISOString(),
    summary,
    trials,
  };

  fs.mkdirSync("benchmarks", { recursive: true });
  const outPath = path.join("benchmarks", "real_device_report.json");
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nSaved V2 hardware report to ${outPath}`);
  console.log("Paired Summary:", JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error("[AMPX Benchmark V2 Error]", err.message);
  process.exit(1);
});
