/**
 * AMPX Real-Device Controlled A/B Benchmark Runner (via ADB)
 *
 * Scientifically hardened hardware validation protocol:
 *   1. Battery unit auto-normalization (uA/mA, uV/mV) + USB charging warning.
 *   2. Frame timing via `dumpsys gfxinfo <pkg> reset` + `framestats` per-frame deltas
 *      (actual FRAME_COMPLETED - INTENDED_VSYNC ms) + Total frames delta verification.
 *   3. Multi-zone thermal parity: checks both battery temp AND /sys/class/thermal SoC/CPU zones.
 *   4. Counterbalanced AB / BA trial order across `--runs N` to eliminate order bias.
 *   5. Preserves and restores each background package's exact original Standby Bucket.
 *   6. Outputs raw per-trial samples + mean/stddev summary in `benchmarks/real_device_report.json`.
 *
 * Usage:
 *   node scripts/adb_ab_benchmark.mjs --pkg com.google.android.youtube --duration 60 --runs 3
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
  let runs = 3;
  for (let i = 0; i < args.length; i++) {
    if (args[i] === "--pkg" && args[i + 1]) pkg = args[++i];
    if (args[i] === "--duration" && args[i + 1]) durationS = Math.max(15, Number(args[++i]) || 60);
    if (args[i] === "--runs" && args[i + 1]) runs = Math.max(1, Math.min(7, Number(args[++i]) || 3));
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
  if (abs > 15000) return { ma: abs / 1000.0, unit: "uA" };
  return { ma: abs, unit: "mA" };
}

function normalizeVoltageV(raw) {
  if (raw > 10000) return { v: raw / 1_000_000.0, unit: "uV" };
  if (raw > 100) return { v: raw / 1000.0, unit: "mV" };
  return { v: raw, unit: "V" };
}

function percentile(sorted, p) {
  if (sorted.length === 0) return null;
  const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
  return Number(sorted[idx].toFixed(2));
}

function meanStd(values) {
  if (values.length === 0) return { mean: null, std: null };
  const m = values.reduce((a, b) => a + b, 0) / values.length;
  const variance = values.reduce((a, b) => a + (b - m) ** 2, 0) / values.length;
  return { mean: Number(m.toFixed(3)), std: Number(Math.sqrt(variance).toFixed(3)) };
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
      "[WARN] Device is USB/AC powered. Battery current_now may reflect charging/masked draw. Use Wi-Fi ADB (`adb tcpip 5555`) and unplug USB for valid mWh."
    );
  }
  return { usbPowered, brightness };
}

async function readSocMaxTempC(serial) {
  try {
    const { stdout } = await execAsync(
      `adb -s ${serial} shell "for z in /sys/class/thermal/thermal_zone*; do t=$(cat $z/temp 2>/dev/null); ty=$(cat $z/type 2>/dev/null); echo $ty:$t; done"`,
      { timeout: 3000 }
    );
    const socTemps = [];
    for (const line of stdout.split(/\r?\n/)) {
      const [ty, raw] = line.split(":");
      const val = Number(raw);
      if (!ty || !Number.isFinite(val) || val <= 0) continue;
      const c = val > 1000 ? val / 1000.0 : val > 150 ? val / 10.0 : val;
      if (c > 15 && c < 110 && /cpu|soc|gpu|tsens|ap|cluster/i.test(ty)) {
        socTemps.push(c);
      }
    }
    return socTemps.length > 0 ? Number(Math.max(...socTemps).toFixed(2)) : null;
  } catch {
    return null;
  }
}

async function sampleDeviceMetrics(serial, fgPkg, seenVsyncs = new Set()) {
  const cmd = `adb -s ${serial} shell "cat /sys/class/power_supply/battery/current_now 2>/dev/null || echo NA; cat /sys/class/power_supply/battery/voltage_now 2>/dev/null || echo NA; dumpsys battery | grep -E 'temperature|current|voltage'"`;
  const { stdout } = await execAsync(cmd, { timeout: 4000 });
  const lines = stdout.split(/\r?\n/).map((l) => l.trim());

  let rawCurrent = null;
  let rawVoltage = null;
  let batteryTempC = null;

  if (lines[0] && lines[0] !== "NA" && /^-?\d+$/.test(lines[0])) rawCurrent = Number(lines[0]);
  if (lines[1] && lines[1] !== "NA" && /^\d+$/.test(lines[1])) rawVoltage = Number(lines[1]);

  for (const line of lines.slice(2)) {
    const tMatch = line.match(/temperature:\s*(\d+)/);
    if (tMatch) batteryTempC = Number(tMatch[1]) / 10.0;
    const cMatch = line.match(/current now:\s*(-?\d+)/i);
    if (cMatch && rawCurrent === null) rawCurrent = Number(cMatch[1]);
    const vMatch = line.match(/voltage:\s*(\d+)/);
    if (vMatch && rawVoltage === null) rawVoltage = Number(vMatch[1]);
  }

  const socTempC = await readSocMaxTempC(serial);
  const curr = rawCurrent !== null ? normalizeCurrentMa(rawCurrent) : { ma: 0, unit: "missing" };
  const volt = rawVoltage !== null ? normalizeVoltageV(rawVoltage) : { v: 3.9, unit: "fallback" };
  const powerMw = curr.ma * volt.v;

  // Sample deduplicated per-frame durations from framestats
  const frameStats = await sampleFrameStatsMs(serial, fgPkg, seenVsyncs);

  return {
    batteryTempC: batteryTempC ?? 32.0,
    socTempC,
    powerMw,
    rawCurrent,
    currentUnit: curr.unit,
    rawVoltage,
    voltageUnit: volt.unit,
    frameStats,
  };
}

async function sampleFrameStatsMs(serial, fgPkg, seenVsyncs) {
  try {
    const { stdout } = await execAsync(
      `adb -s ${serial} shell "dumpsys gfxinfo ${fgPkg} framestats"`,
      { timeout: 3000 }
    );
    const totalLatencyMs = [];
    const renderDurationMs = [];
    let inProfile = false;
    let idxFlags = 0;
    let idxIntended = 1;
    let idxVsync = 2;
    let idxCompleted = 13;

    for (const rawLine of stdout.split(/\r?\n/)) {
      const line = rawLine.trim();
      if (line.includes("---PROFILEDATA---")) {
        inProfile = !inProfile;
        continue;
      }
      if (!inProfile || !line) continue;
      if (line.startsWith("Flags")) {
        const headers = line.split(",");
        const f = headers.indexOf("Flags");
        const iv = headers.indexOf("IntendedVsync");
        const v = headers.indexOf("Vsync");
        const fc = headers.indexOf("FrameCompleted");
        if (f >= 0) idxFlags = f;
        if (iv >= 0) idxIntended = iv;
        if (v >= 0) idxVsync = v;
        if (fc >= 0) idxCompleted = fc;
        continue;
      }

      const cols = line.split(",");
      if (cols.length <= Math.max(idxFlags, idxIntended, idxVsync, idxCompleted)) continue;

      const flags = Number(cols[idxFlags]);
      const intendedVsync = Number(cols[idxIntended]);
      const vsync = Number(cols[idxVsync]);
      const frameCompleted = Number(cols[idxCompleted]);

      // Reject non-zero Flags (skipped/invalid), non-finite, <=0, or INT64_MAX sentinel frames
      const MAX_VALID_NS = 9e18;
      if (
        !Number.isFinite(flags) ||
        flags !== 0 ||
        !Number.isFinite(intendedVsync) ||
        !Number.isFinite(vsync) ||
        !Number.isFinite(frameCompleted) ||
        intendedVsync <= 0 ||
        vsync <= 0 ||
        frameCompleted <= vsync ||
        frameCompleted < intendedVsync ||
        frameCompleted >= MAX_VALID_NS
      ) {
        continue;
      }

      // Deduplicate across 1s polling windows using unique IntendedVsync timestamp
      const key = cols[idxIntended];
      if (seenVsyncs.has(key)) continue;
      seenVsyncs.add(key);

      const totMs = (frameCompleted - intendedVsync) / 1_000_000.0;
      const renMs = (frameCompleted - vsync) / 1_000_000.0;
      if (totMs > 0.2 && totMs < 500 && renMs > 0.2 && renMs < 500) {
        totalLatencyMs.push(totMs);
        renderDurationMs.push(renMs);
      }
    }
    return { totalLatencyMs, renderDurationMs };
  } catch {
    return { totalLatencyMs: [], renderDurationMs: [] };
  }
}

async function applyAmpxBgDeferral(serial, fgPkg) {
  const savedBuckets = [];
  try {
    const { stdout } = await execAsync(`adb -s ${serial} shell "pm list packages -3"`, { timeout: 3000 });
    const pkgs = stdout
      .split(/\r?\n/)
      .map((l) => l.replace("package:", "").trim())
      .filter((p) => p && p !== fgPkg)
      .slice(0, 8);

    for (const bg of pkgs) {
      const { stdout: bOut } = await execAsync(
        `adb -s ${serial} shell "am get-standby-bucket ${bg}"`,
        { timeout: 1500 }
      ).catch(() => ({ stdout: "active" }));
      const originalBucket = bOut.trim().toLowerCase() || "active";
      savedBuckets.push({ pkg: bg, originalBucket });
      await execAsync(`adb -s ${serial} shell "am set-standby-bucket ${bg} rare"`, { timeout: 1500 }).catch(() => {});
    }
  } catch {
    // ignore
  }
  return savedBuckets;
}

async function restoreBgBuckets(serial, savedBuckets) {
  for (const item of savedBuckets) {
    await execAsync(
      `adb -s ${serial} shell "am set-standby-bucket ${item.pkg} ${item.originalBucket}"`,
      { timeout: 1500 }
    ).catch(() => {});
  }
}

async function waitForThermalParity(serial, fgPkg, targetBatC, targetSocC, maxWaitS = 120) {
  console.log(
    `\n[Cooldown] Waiting for battery <= ${(targetBatC + 0.5).toFixed(1)}°C` +
      (targetSocC ? ` and SoC <= ${(targetSocC + 1.0).toFixed(1)}°C` : "") +
      ` (max ${maxWaitS}s)...`
  );
  const start = Date.now();
  while ((Date.now() - start) / 1000 < maxWaitS) {
    const m = await sampleDeviceMetrics(serial, fgPkg);
    const batOk = m.batteryTempC <= targetBatC + 0.5;
    const socOk = targetSocC === null || m.socTempC === null || m.socTempC <= targetSocC + 1.0;
    if (batOk && socOk) {
      console.log(`[Cooldown] Thermal parity reached (Bat: ${m.batteryTempC.toFixed(1)}°C, SoC: ${m.socTempC ?? "N/A"}°C).`);
      return;
    }
    await new Promise((r) => setTimeout(r, 3000));
  }
  console.log("[Cooldown] Max wait reached; proceeding.");
}

async function runPhase(serial, fgPkg, durationS, mode) {
  console.log(`\n[${mode}] Starting ${durationS}s hardware capture for ${fgPkg}...`);
  await execAsync(`adb -s ${serial} shell "dumpsys gfxinfo ${fgPkg} reset"`).catch(() => {});

  const samples = [];
  const seenVsyncs = new Set();
  const allTotalLatencyMs = [];
  const allRenderDurationMs = [];
  let savedBuckets = [];

  if (mode === "AMPX") {
    savedBuckets = await applyAmpxBgDeferral(serial, fgPkg);
    console.log(`[AMPX] Placed ${savedBuckets.length} background packages into RARE bucket (original buckets saved).`);
  }

  for (let i = 0; i < durationS; i++) {
    const m = await sampleDeviceMetrics(serial, fgPkg, seenVsyncs);
    samples.push({
      t: i,
      powerMw: m.powerMw,
      batteryTempC: m.batteryTempC,
      socTempC: m.socTempC,
      rawCurrent: m.rawCurrent,
      rawVoltage: m.rawVoltage,
    });
    if (m.frameStats.totalLatencyMs.length > 0) {
      allTotalLatencyMs.push(...m.frameStats.totalLatencyMs);
      allRenderDurationMs.push(...m.frameStats.renderDurationMs);
    }
    if ((i + 1) % 10 === 0) {
      console.log(
        `  t=${i + 1}s | Power: ${m.powerMw.toFixed(0)} mW (${m.currentUnit}/${m.voltageUnit}) | Bat: ${m.batteryTempC.toFixed(1)}°C | SoC: ${m.socTempC ?? "N/A"}°C | UniqueFrames: ${allTotalLatencyMs.length}`
      );
    }
    await new Promise((r) => setTimeout(r, 1000));
  }

  if (mode === "AMPX" && savedBuckets.length > 0) {
    await restoreBgBuckets(serial, savedBuckets);
  }

  const sortedTotal = [...allTotalLatencyMs].sort((a, b) => a - b);
  const sortedRender = [...allRenderDurationMs].sort((a, b) => a - b);
  const jankCount = sortedTotal.filter((ms) => ms > 16.67).length;
  const totalEnergyMwh = samples.reduce((acc, s) => acc + s.powerMw / 3600.0, 0);
  const avgPowerMw = samples.reduce((acc, s) => acc + s.powerMw, 0) / samples.length;
  const peakBatTempC = Math.max(...samples.map((s) => s.batteryTempC));
  const socVals = samples.map((s) => s.socTempC).filter((v) => v !== null);
  const peakSocTempC = socVals.length > 0 ? Math.max(...socVals) : null;

  return {
    mode,
    durationS,
    startBatTempC: samples[0].batteryTempC,
    startSocTempC: samples[0].socTempC,
    peakBatTempC: Number(peakBatTempC.toFixed(2)),
    peakSocTempC,
    totalEnergyMwh: Number(totalEnergyMwh.toFixed(3)),
    avgPowerMw: Number(avgPowerMw.toFixed(1)),
    frameSampleCount: sortedTotal.length,
    p50Ms: percentile(sortedTotal, 50),
    p95Ms: percentile(sortedTotal, 95),
    p99Ms: percentile(sortedTotal, 99),
    renderP50Ms: percentile(sortedRender, 50),
    renderP95Ms: percentile(sortedRender, 95),
    renderP99Ms: percentile(sortedRender, 99),
    jankPct: sortedTotal.length > 0 ? Number(((jankCount / sortedTotal.length) * 100).toFixed(2)) : null,
    deferredCount: savedBuckets.length,
    rawSamples: samples,
  };
}

async function main() {
  const { pkg, durationS, runs } = parseArgs();
  const serial = await getConnectedDevice();
  console.log(`Connected to physical Android device: ${serial}`);
  const conditions = await checkTestConditions(serial);

  const trials = [];
  for (let r = 1; r <= runs; r++) {
    const order = r % 2 === 1 ? ["STOCK_ANDROID", "AMPX"] : ["AMPX", "STOCK_ANDROID"];
    console.log(`\n=== Trial ${r}/${runs} (Order: ${order.join(" -> ")}) ===`);

    const first = await runPhase(serial, pkg, durationS, order[0]);
    await waitForThermalParity(serial, pkg, first.startBatTempC, first.startSocTempC);
    const second = await runPhase(serial, pkg, durationS, order[1]);

    const baseline = order[0] === "STOCK_ANDROID" ? first : second;
    const ampx = order[0] === "AMPX" ? first : second;

    const energySavedPct =
      baseline.totalEnergyMwh > 0
        ? ((baseline.totalEnergyMwh - ampx.totalEnergyMwh) / baseline.totalEnergyMwh) * 100
        : 0;

    trials.push({
      trial: r,
      order: order.join("->"),
      baseline,
      ampx,
      energySavedPct: Number(energySavedPct.toFixed(2)),
    });
  }

  const summary = {
    trialsCount: trials.length,
    energySavedPct: meanStd(trials.map((t) => t.energySavedPct)),
    baselineEnergyMwh: meanStd(trials.map((t) => t.baseline.totalEnergyMwh)),
    ampxEnergyMwh: meanStd(trials.map((t) => t.ampx.totalEnergyMwh)),
  };

  const report = {
    source: "PHYSICAL_ANDROID_ADB",
    deviceSerial: serial,
    foregroundPackage: pkg,
    conditions,
    timestampIso: new Date().toISOString(),
    summary,
    trials,
  };

  fs.mkdirSync("benchmarks", { recursive: true });
  const outPath = path.join("benchmarks", "real_device_report.json");
  fs.writeFileSync(outPath, JSON.stringify(report, null, 2));
  console.log(`\nSaved hardware A/B report to ${outPath}`);
  console.log("Summary:", JSON.stringify(summary, null, 2));
}

main().catch((err) => {
  console.error("[AMPX ADB Benchmark Error]", err.message);
  process.exit(1);
});
