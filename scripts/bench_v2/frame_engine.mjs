/**
 * AMPX Benchmark V2.0 — Module 2: Frame Performance Engine
 *
 * - Queries actual device display refresh rate (60Hz / 90Hz / 120Hz / 144Hz).
 * - Reports 4 distinct metrics:
 *     1. Total frame latency (FrameCompleted - IntendedVsync)
 *     2. Render duration (FrameCompleted - Vsync)
 *     3. Frame interval (IntendedVsync[k] - IntendedVsync[k-1])
 *     4. Refresh-rate-aware jank % (frames exceeding 1000 / refreshHz)
 * - Deduplicates via IntendedVsync and rejects Flags != 0 or INT64_MAX sentinels.
 */

import { exec } from "node:child_process";
import { promisify } from "node:util";

const execAsync = promisify(exec);

export async function detectDisplayRefreshHz(serial) {
  try {
    const { stdout } = await execAsync(
      `adb -s ${serial} shell "dumpsys display | grep -E 'fps=|renderFrameRate' | head -n 3"`,
      { timeout: 3000 }
    );
    const match = stdout.match(/fps=([\d.]+)|renderFrameRate\s*([\d.]+)/i);
    const hz = match ? Number(match[1] || match[2]) : null;
    if (hz && Number.isFinite(hz) && hz >= 30 && hz <= 240) {
      return { refreshHz: Number(hz.toFixed(1)), deadlineMs: Number((1000.0 / hz).toFixed(2)) };
    }
  } catch {
    // ignore
  }
  return { refreshHz: 60.0, deadlineMs: 16.67, fallbackAssumed: true };
}

export async function resetGfxInfo(serial, fgPkg) {
  await execAsync(`adb -s ${serial} shell "dumpsys gfxinfo ${fgPkg} reset"`, { timeout: 2000 }).catch(() => {});
}

export async function sampleFrameStats(serial, fgPkg, seenVsyncs) {
  try {
    const { stdout } = await execAsync(
      `adb -s ${serial} shell "dumpsys gfxinfo ${fgPkg} framestats"`,
      { timeout: 3000 }
    );

    const totalLatencyMs = [];
    const renderDurationMs = [];
    const intendedVsyncsNs = [];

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

      const key = cols[idxIntended];
      if (seenVsyncs.has(key)) continue;
      seenVsyncs.add(key);

      const totMs = (frameCompleted - intendedVsync) / 1_000_000.0;
      const renMs = (frameCompleted - vsync) / 1_000_000.0;
      if (totMs > 0.2 && totMs < 500 && renMs > 0.2 && renMs < 500) {
        totalLatencyMs.push(totMs);
        renderDurationMs.push(renMs);
        intendedVsyncsNs.push(intendedVsync);
      }
    }

    return { totalLatencyMs, renderDurationMs, intendedVsyncsNs };
  } catch {
    return { totalLatencyMs: [], renderDurationMs: [], intendedVsyncsNs: [] };
  }
}

export function summarizeFrames(allTotalMs, allRenderMs, allIntendedNs, deadlineMs) {
  const pct = (sorted, p) => {
    if (sorted.length === 0) return null;
    const idx = Math.min(sorted.length - 1, Math.floor((p / 100) * sorted.length));
    return Number(sorted[idx].toFixed(2));
  };

  const sortedTotal = [...allTotalMs].sort((a, b) => a - b);
  const sortedRender = [...allRenderMs].sort((a, b) => a - b);

  // Frame-to-frame interval from sorted IntendedVsync timestamps
  const sortedVsync = [...allIntendedNs].sort((a, b) => a - b);
  const intervalsMs = [];
  for (let i = 1; i < sortedVsync.length; i++) {
    const dt = (sortedVsync[i] - sortedVsync[i - 1]) / 1_000_000.0;
    if (dt > 1.0 && dt < 250.0) intervalsMs.push(dt);
  }
  const sortedIntervals = intervalsMs.sort((a, b) => a - b);

  const jankCount = sortedTotal.filter((ms) => ms > deadlineMs).length;

  return {
    frameSampleCount: sortedTotal.length,
    deadlineMs,
    totalLatency: {
      p50Ms: pct(sortedTotal, 50),
      p95Ms: pct(sortedTotal, 95),
      p99Ms: pct(sortedTotal, 99),
    },
    renderDuration: {
      p50Ms: pct(sortedRender, 50),
      p95Ms: pct(sortedRender, 95),
      p99Ms: pct(sortedRender, 99),
    },
    frameInterval: {
      p50Ms: pct(sortedIntervals, 50),
      p95Ms: pct(sortedIntervals, 95),
    },
    jankPct: sortedTotal.length > 0 ? Number(((jankCount / sortedTotal.length) * 100).toFixed(2)) : null,
  };
}
