/**
 * AMPX Benchmark V2.0 — Module 1: Battery Measurement Engine
 *
 * - Source-aware unit handling (Linux power_supply sysfs uA/uV vs dumpsys battery).
 * - Never fabricates fallback values (returns null on missing sensors).
 * - Trapezoidal power integration over monotonic timestamps (mWh).
 */

import { exec } from "node:child_process";
import { promisify } from "node:util";

const execAsync = promisify(exec);

export async function checkPowerConditions(serial) {
  const { stdout } = await execAsync(
    `adb -s ${serial} shell "dumpsys battery | grep -E 'status|USB powered|AC powered'; settings get system screen_brightness"`,
    { timeout: 3000 }
  );
  const usbPowered = /USB powered:\s*true/i.test(stdout) || /AC powered:\s*true/i.test(stdout);
  const lines = stdout.trim().split(/\r?\n/);
  const brightness = Number(lines[lines.length - 1]);
  return {
    usbPowered,
    brightness: Number.isFinite(brightness) ? brightness : null,
  };
}

/**
 * Reads battery current, voltage, and temperature with explicit source attribution.
 * sysfs `power_supply/battery/current_now` & `voltage_now` are documented in Linux kernel
 * ABI as microamps (uA) and microvolts (uV) unless `--current-unit mA` is explicitly passed.
 */
export async function sampleBattery(serial, currentUnitOverride = "auto") {
  const cmd = `adb -s ${serial} shell "cat /sys/class/power_supply/battery/current_now 2>/dev/null || echo NA; cat /sys/class/power_supply/battery/voltage_now 2>/dev/null || echo NA; cat /sys/class/power_supply/battery/temp 2>/dev/null || echo NA"`;
  const { stdout } = await execAsync(cmd, { timeout: 3000 });
  const [rawCurrStr, rawVoltStr, rawTempStr] = stdout.split(/\r?\n/).map((s) => s.trim());

  let currentMa = null;
  let currentSource = null;
  let rawCurrent = null;

  if (rawCurrStr && rawCurrStr !== "NA" && /^-?\d+$/.test(rawCurrStr)) {
    rawCurrent = Number(rawCurrStr);
    if (currentUnitOverride === "mA") {
      currentMa = Math.abs(rawCurrent);
      currentSource = "sysfs:current_now(mA_override)";
    } else if (currentUnitOverride === "uA" || currentUnitOverride === "auto") {
      // Standard Linux power_supply ABI specifies microamps (uA)
      currentMa = Math.abs(rawCurrent) / 1000.0;
      currentSource = "sysfs:current_now(uA_abi)";
    }
  }

  let voltageV = null;
  let voltageSource = null;
  let rawVoltage = null;

  if (rawVoltStr && rawVoltStr !== "NA" && /^\d+$/.test(rawVoltStr)) {
    rawVoltage = Number(rawVoltStr);
    // Standard Linux power_supply ABI specifies microvolts (uV)
    voltageV = rawVoltage / 1_000_000.0;
    voltageSource = "sysfs:voltage_now(uV_abi)";
  }

  let batteryTempC = null;
  let tempSource = null;
  if (rawTempStr && rawTempStr !== "NA" && /^-?\d+$/.test(rawTempStr)) {
    batteryTempC = Number(rawTempStr) / 10.0;
    tempSource = "sysfs:temp(0.1C)";
  }

  const validPower = currentMa !== null && voltageV !== null && currentMa > 0 && voltageV > 2.5 && voltageV < 5.0;
  const powerMw = validPower ? currentMa * voltageV : null;

  return {
    timestampMs: performance.now(),
    powerMw,
    currentMa,
    voltageV,
    batteryTempC,
    rawCurrent,
    rawVoltage,
    sources: { currentSource, voltageSource, tempSource },
    valid: validPower && batteryTempC !== null,
  };
}

/**
 * Trapezoidal energy integration using actual elapsed monotonic timestamps.
 * Returns null if any sample in the phase had invalid/missing power.
 */
export function integrateEnergyTrapezoidalMwh(samples) {
  if (samples.length < 2) return null;
  let energyMwh = 0;
  for (let i = 1; i < samples.length; i++) {
    const prev = samples[i - 1];
    const curr = samples[i];
    if (prev.powerMw === null || curr.powerMw === null) return null;
    const dtHours = (curr.timestampMs - prev.timestampMs) / 3_600_000.0;
    if (dtHours <= 0) continue;
    energyMwh += ((prev.powerMw + curr.powerMw) / 2.0) * dtHours;
  }
  return Number(energyMwh.toFixed(4));
}
