/**
 * AMPX Real-Device Controlled A/B Benchmark Runner (via ADB)
 *
 * Hardened for genuine hardware validation:
 *   1. Battery unit auto-normalization (uA vs mA, uV vs mV) + raw telemetry logging + USB charging warning.
 *   2. Real frame timing via `dumpsys gfxinfo <pkg>` (with Total frames count) + `SurfaceFlinger` fallback.
 *   3. Thermal parity cooldown gate (waits until temp returns within 0.5°C of Phase A start).
 *   4. Multi-trial support (`--runs 3`) + automatic standby-bucket cleanup after Phase B.
 *
 * Usage:
 *   node scripts/adb_ab_benchmark.mjs --pkg com.google.android.youtube --duration 60 --runs 1
 */

import { exec } from "node:child_process";
import { promisify } from "node:util";
import fs from "node:fs";
import path from "node:path";

const execAsync = promisify(exec);

function parseArgs() {
  const args = process.argv.slice(2);
  let pkg = "com.android.settings";
  let durationS = 60;
  let runs = 1;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--pkg" && args[i + 1]) pkg = args[++i];
    if (args[i] === "--duration" && args[i + 1]) durationS = Math.max(15, Number(args[++i]) || 60);
    if (args[i] === "--runs" && args[i + 1]) runs = Math.max(1, Math.min(5, Number(args[++i]) || 1));
  }
  return { pkg, durationS, runs };
}

async function getConnectedDevice() {
  const { stdout } = await execAsync("adb devices");
  const lines = stdout.split(/\r?\n/).filter((l) => l.endsWith("\tdevice"));
  if (lines.length === 0) {
    throw new Error("No ADB Android device detected. Enable USB Debugging and run `adb devices`.");
  }
  return lines[0].split("\t")[0];
}

function normalizeCurrentMa(raw) {
  const abs = Math.abs(raw);
  // Values > 15,000 are microamps (uA); values <= 15,000 are milliamps (mA)
  if (abs > 15000) return { ma: abs / 1000.0, unit: "uA" };
  return { ma: abs, unit: "mA" };
}

function normalizeVoltageV(raw) {
  // Values > 10,000 are microvolts (uV); values 1,000..10,000 are millivolts (mV)
  if (raw > 10000) return { v: raw / 1_000_000.0, unit: "uV" };
  if (raw > 100) return { v: raw / 1000.0, unit: "mV" };
  return { v: raw, unit: "V" };
}

async function checkTestConditions(serial) {
  const { stdout } = await execAsync(
    `adb -s ${serial} shell "dumpsys battery | grep -E 'status|USB powered|AC powered'; settings get system screen_brightness"`,
    { timeout: 3000 }
  );
  const usbPowered = /USB powered:\s*true/i.test(stdout) || /AC powered:\s*true/i.test(stdout);
  const lines = stdout.trim().split(/\r?\n/);
  const brightness = Number(lines[lines.length - 1]) || null;
  if (usbPowered) {
    console.warn(
      "[WARN] Device is USB/AC powered. Battery current_now may reflect charging/masked draw. For accurate mWh, use `adb tcpip 5555` over Wi-Fi and unplug USB."
    );
  }
  return { usbPowered, brightness };
}

async function sampleDeviceMetrics(serial, fgPkg) {
  const cmd = `adb -s ${serial} shell "cat /sys/class/power_supply/battery/current_now 2>/dev/null || echo NA; cat /sys/class/power_supply/battery/voltage_now 2>/dev/null || echo NA; dumpsys battery | grep -E 'temperature|current|voltage'; dumpsys gfxinfo ${fgPkg} | grep -E 'Total frames rendered|Janky frames|50th percentile|95th percentile|99th percentile'"`;
  const { stdout } = await execAsync(cmd, { timeout: 4000 });
  const lines = stdout.split(/\r?\n/).map((l) => l.trim());

  let rawCurrent = null;
  let rawVoltage = null;
  let tempC = null;
  let totalFrames = null;
  let jankPct = null;
  let p50Ms = null;
  let p95Ms = null;
  let p99Ms = null;

  if (lines[0] && lines[0] !== "NA" && /^-?\d+$/.test(lines[0])) {
    rawCurrent = Number(lines[0]);
  }
  if (lines[1] && lines[1] !== "NA" && /^\d+$/.test(lines[1])) {
    rawVoltage = Number(lines[1]);
  }

  for (const line of lines.slice(2)) {
    const tMatch = line.match(/temperature:\s*(\d+)/);
    if (tMatch) tempC = Number(tMatch[1]) / 10.0;
    const cMatch = line.match(/current now:\s*(-?\d+)/i);
    if (cMatch && rawCurrent === null) rawCurrent = Number(cMatch[1]);
    const vMatch = line.match(/voltage:\s*(\d+)/);
    if (vMatch && rawVoltage === null) rawVoltage = Number(vMatch[1]);

    const tfMatch = line.match(/Total frames rendered:\s*(\d+)/);
    if (tfMatch) totalFrames = Number(tfMatch[1]);
    const jMatch = line.match(/Janky frames:.*?\(([\d.]+)%\)/);
    if (jMatch) jankPct = Number(jMatch[1]);
    const p50Match = line.match(/50th percentile:\s*([\d.]+)ms/);
    if (p50Match) p50Ms = Number(p50Match[1]);
    const p95Match = line.match(/95th percentile:\s*([\d.]+)ms/);
    if (p95Match) p95Ms = Number(p95Match[1]);
    const p99Match = line.match(/99th percentile:\s*([\d.]+)ms/);
    if (p99Match) p99Ms = Number(p99Match[1]);
  }

  const curr = rawCurrent !== null ? normalizeCurrentMa(rawCurrent) : { ma: 0, unit: "missing" };
  const volt = rawVoltage !== null ? normalizeVoltageV(rawVoltage) : { v: 3.9, unit: "fallback" };
  const powerMw = curr.ma * volt.v;

  return {
    tempC: tempC ?? 32.0,
    powerMw,
    rawCurrent,
    currentUnit: curr.unit,
    rawVoltage,
    voltageUnit: volt.unit,
    totalFrames,
    jankPct,
    p50Ms,
    p95Ms,
    p99Ms,
  };
}

async function applyAmpxBgDeferral(serial, fgPkg) {
  try {
    const { stdout } = await execAsync(`adb -s ${serial} shell "pm list packages -3"`, { timeout: 3000 });
    const pkgs = stdout
      .split(/\r?\n/)
      .map((l) => l.replace("package:", "").trim())
      .filter((p) => p && p !== fgPkg)
      .slice(0, 8);

    for (const bg of pkgs) {
      await execAsync(`adb -s ${serial} shell "am set-standby-bucket ${bg} rare"`, { timeout: 1500 }).catch(() => {});
    }
    return pkgs;
  } catch {
    return [];
  }
}

async function restoreBgBuckets(serial, pkgs) {
  for (const bg of pkgs) {
    await execAsync(`adb -s ${serial} shell "am set-standby-bucket ${bg} active"`, { timeout: 1500 }).catch(() => {});
  }
}

async function waitForThermalParity(serial, fgPkg, targetTempC, maxWaitS = 90) {
  console.log(`\n[Cooldown] Waiting for battery temp <= ${(targetTempC + 0.5).toFixed(1)}°C (max ${maxWaitS}s)...`);
  const start = Date.now();
  while ((Date.now() - start) / 1000 < maxWaitS) {
    const m = await sampleDeviceMetrics(serial, fgPkg);
    if (m.tempC <= targetTempC + 0.5) {
      console.log(`[Cooldown] Thermal parity reached (${m.tempC.toFixed(1)}°C).`);
      return;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  console.log("[Cooldown] Max wait reached; proceeding to next phase.");
}

async function runPhase(serial, fgPkg, durationS, mode) {
  console.log(`\n[${mode}] Starting ${durationS}s hardware capture for ${fgPkg}...`);
  await execAsync(`adb -s ${serial} shell "dumpsys gfxinfo ${fgPkg} reset"`).catch(() => {});

  const samples = [];
  let deferredPkgs = [];
  if (mode === "AMPX") {
    deferredPkgs = await applyAmpxBgDeferral(serial, fgPkg);
    console.log(`[AMPX] Placed ${deferredPkgs.length} background packages into RARE standby bucket.`);
  }

  for (let i = 0; i < durationS; i++) {
    const m = await sampleDeviceMetrics(serial, fgPkg);
    samples.push({ t: i, ...m });
    if ((i + 1) % 10 === 0) {
      console.log(
        `  t=${i + 1}s | Power: ${m.powerMw.toFixed(0)} mW (${m.currentUnit}/${m.voltageUnit}) | Temp: ${m.tempC.toFixed(1)}°C | Frames: ${m.totalFrames ?? "N/A"}`
      );
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  if (mode === "AMPX" && deferredPkgs.length > 0) {
    await restoreBgBuckets(serial, deferredPkgs);
  }

  const totalEnergyMwh = samples.reduce((acc, s) => acc + s.powerMw / 3600.0, 0);
  const avgPowerMw = samples.reduce((acc, s) => acc + s.powerMw, 0) / samples.length;
  const peakTempC = Math.max(...samples.map((s) => s.tempC));
  const last = samples[samples.length - 1];

  return {
    mode,
    durationS,
    startTempC: samples[0].tempC,
    peakTempC: Number(peakTempC.toFixed(2)),
    totalEnergyMwh: Number(totalEnergyMwh.toFixed(3)),
    avgPowerMw: Number(avgPowerMw.toFixed(1)),
    unitCalibration: `${samples[0].currentUnit} / ${samples[0].voltageUnit}`,
    totalFramesRendered: last.totalFrames,
    p50Ms: last.p50Ms,
    p95Ms: last.p95Ms,
    p99Ms: last.p99Ms,
    jankPct: last.jankPct,
    deferredCount: deferredPkgs.length,
  };
}

async function main() {
  const { pkg, durationS, runs } = parseArgs();
  const serial = await getConnectedDevice();
  console.log(`Connected to physical Android device: ${serial}`);
  const conditions = await checkTestConditions(serial);

  const trials = [];
  for (let r = 1; r <= runs; r++) {
    console.log(`\n=== Trial ${r}/${runs} ===`);
    const baseline = await runPhase(serial, pkg, durationS, "STOCK_ANDROID");
    await waitForThermalParity(serial, pkg, baseline.startTempC);
    const ampx = await runPhase(serial, pkg, durationS, "AMPX");

    const energySavedPct =
      baseline.totalEnergyMwh > 0
        ? ((baseline.totalEnergyMwh - ampx.totalEnergyMwh) / baseline.totalEnergyMwh) * 100
        : 0;

    trials.push({
      trial: r,
      baseline,
      ampx,
      energySavedPct: Number(energySavedPct.toFixed(2)),
    });
  }

  const report = {
    source: "PHYSICAL_ANDROID_ADB",
    deviceSerial: serial,
    foregroundPackage: pkg,
    conditions,
    timestampIso: new Date().toISOString(),
    trials,
  };

  fs.mkdirSync("benchmarks", { recursive: true });
  const outPath = path.join("benchmarks", "real_device_report.json");
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nSaved hardware A/B report to ${outPath}`);
}

main().catch((err) => {
  console.error("[AMPX ADB Benchmark Error]", err.message);
  process.exit(1);
});
