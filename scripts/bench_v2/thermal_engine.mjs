/**
 * AMPX Benchmark V2.0 — Module 3: Thermal & Frequency Monitoring Engine
 *
 * - Records individual thermal-zone names & temperatures (/sys/class/thermal).
 * - Records CPU cluster frequencies (/sys/devices/system/cpu/cpufreq/policy*).
 * - Never silently accepts thermal parity if required SoC sensors are unavailable.
 */

import { exec } from "node:child_process";
import { promisify } from "node:util";

const execAsync = promisify(exec);

export async function sampleThermalAndFreq(serial) {
  const cmd = `adb -s ${serial} shell "for z in /sys/class/thermal/thermal_zone*; do t=$(cat $z/temp 2>/dev/null); ty=$(cat $z/type 2>/dev/null); echo Z:$ty:$t; done; for p in /sys/devices/system/cpu/cpufreq/policy*; do f=$(cat $p/scaling_cur_freq 2>/dev/null); echo F:$(basename $p):$f; done"`;
  try {
    const { stdout } = await execAsync(cmd, { timeout: 3500 });
    const zones = {};
    const socTemps = [];
    const cpuFreqKhz = {};

    for (const line of stdout.split(/\r?\n/)) {
      if (line.startsWith("Z:")) {
        const [, ty, raw] = line.split(":");
        const val = Number(raw);
        if (!ty || !Number.isFinite(val) || val <= 0) continue;
        const c = val > 1000 ? val / 1000.0 : val > 150 ? val / 10.0 : val;
        if (c > 15 && c < 115) {
          zones[ty] = Number(c.toFixed(2));
          if (/cpu|soc|gpu|tsens|ap|cluster/i.test(ty)) {
            socTemps.push(c);
          }
        }
      } else if (line.startsWith("F:")) {
        const [, policy, rawFreq] = line.split(":");
        const khz = Number(rawFreq);
        if (policy && Number.isFinite(khz) && khz > 0) {
          cpuFreqKhz[policy] = khz;
        }
      }
    }

    const maxSocTempC = socTemps.length > 0 ? Number(Math.max(...socTemps).toFixed(2)) : null;
    return { maxSocTempC, zones, cpuFreqKhz };
  } catch {
    return { maxSocTempC: null, zones: {}, cpuFreqKhz: {} };
  }
}

/**
 * Strict thermal parity check: returns { verified: false } if SoC or battery temp is null.
 */
export function checkThermalParity(currBatC, targetBatC, currSocC, targetSocC) {
  if (currBatC === null || targetBatC === null) {
    return { verified: false, reason: "Battery temperature sensor unavailable" };
  }
  if (currSocC === null || targetSocC === null) {
    return { verified: false, reason: "SoC thermal zone sensor unavailable" };
  }
  const batOk = currBatC <= targetBatC + 0.5;
  const socOk = currSocC <= targetSocC + 1.0;
  return {
    verified: batOk && socOk,
    reason: batOk && socOk ? "Parity reached" : `Waiting (Bat ${currBatC}°C vs ${targetBatC}°C, SoC ${currSocC}°C vs ${targetSocC}°C)`,
  };
}
