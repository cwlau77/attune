import type { Landmark } from "../landmarks";
import { LANDMARK_ASPECT } from "../../config";
import { percentile } from "../percentile";

/**
 * Hold-still and comfortable-sweep captures (PRD v2 scope item 3). These feed adaptation
 * (smoothing, target size, cursor gain) and nothing else. They are NEVER shown as a
 * frequency or labelled as anything clinical; they describe how a hand moves, not why.
 */

const KEY = "attune.motion";

/** What setup shows for each capture. The landing page reuses these so its copy can't drift. */
export const STILL_STEP = {
  title: "Hold still",
  instruction: "Rest your hand where it's comfortable, open and relaxed, and keep it there.",
};
export const SWEEP_STEP = {
  title: "Your comfortable area",
  instruction: "Slowly move your hand around the area you can reach without stretching.",
};
const SCHEMA = 1;

export interface Point {
  x: number;
  y: number;
}

export interface MotionProfile {
  schema: 1;
  capturedAt: string;
  /** RMS distance of the tip from its mean during the hold, in frame-HEIGHT units
   *  (x scaled by LANDMARK_ASPECT so the distance is isotropic). */
  jitter: number;
  /** 95th-percentile distance from the mean during the hold, same units. */
  p95Deviation: number;
  /** p5..p95 of the tip during the sweep, in raw normalised frame coordinates (0..1). */
  reach: { x0: number; x1: number; y0: number; y1: number };
}

/** The point HandInput.tip tracks: the thumb–index midpoint, in raw normalised coordinates. */
export function tipPoint(lm: Landmark[]): Point {
  return { x: (lm[4].x + lm[8].x) / 2, y: (lm[4].y + lm[8].y) / 2 };
}

export function summarizeStill(points: Point[]): { jitter: number; p95Deviation: number } {
  const mx = points.reduce((a, p) => a + p.x, 0) / points.length;
  const my = points.reduce((a, p) => a + p.y, 0) / points.length;
  const d = points.map((p) => Math.hypot((p.x - mx) * LANDMARK_ASPECT, p.y - my));
  const jitter = Math.sqrt(d.reduce((a, v) => a + v * v, 0) / d.length);
  return { jitter, p95Deviation: percentile([...d].sort((a, b) => a - b), 95) };
}

export function summarizeSweep(points: Point[]): MotionProfile["reach"] {
  const xs = points.map((p) => p.x).sort((a, b) => a - b);
  const ys = points.map((p) => p.y).sort((a, b) => a - b);
  return { x0: percentile(xs, 5), x1: percentile(xs, 95), y0: percentile(ys, 5), y1: percentile(ys, 95) };
}

/** Rejects only GROSS movement. A hand that cannot hold still is exactly whom adaptation is
 *  for, so its natural jitter must pass; a wave or a repositioned hand must not. */
export const MAX_STILL_P95 = 0.15;
/** Minimum sweep box, raw normalised units: smaller means they barely moved. */
export const MIN_REACH_W = 0.15;
export const MIN_REACH_H = 0.1;

export function saveMotion(m: Omit<MotionProfile, "schema" | "capturedAt">): void {
  try {
    const profile: MotionProfile = { schema: SCHEMA, capturedAt: new Date().toISOString(), ...m };
    localStorage.setItem(KEY, JSON.stringify(profile));
  } catch {
    // Storage blocked: the capture is simply not persisted. Adaptation falls back to defaults.
  }
}

export function loadMotion(): MotionProfile | null {
  try {
    const p = JSON.parse(localStorage.getItem(KEY) ?? "null");
    return p && p.schema === SCHEMA && Number.isFinite(p.jitter) && p.reach ? p : null;
  } catch {
    return null;
  }
}

/** Desk check: a tip on a circle of known radius, and a sweep over a known box. */
export function verifyMotion(): boolean {
  const r = 0.01;
  const still = Array.from({ length: 200 }, (_, i) => {
    const a = (2 * Math.PI * i) / 200;
    return { x: 0.5 + (r * Math.cos(a)) / LANDMARK_ASPECT, y: 0.5 + r * Math.sin(a) };
  });
  const s = summarizeStill(still);
  const sweep = Array.from({ length: 400 }, (_, i) => ({ x: 0.2 + 0.6 * ((i * 37) % 400) / 400, y: 0.3 + 0.4 * ((i * 91) % 400) / 400 }));
  const b = summarizeSweep(sweep);
  const near = (a: number, e: number, tol: number) => Math.abs(a - e) < tol;
  const pass =
    near(s.jitter, r, 1e-4) && near(s.p95Deviation, r, 1e-4) &&
    near(b.x0, 0.23, 0.01) && near(b.x1, 0.77, 0.01) && near(b.y0, 0.32, 0.01) && near(b.y1, 0.68, 0.01);
  console.log(`[attune] motion check ${pass ? "PASSED" : "FAILED"}: jitter ${s.jitter.toFixed(4)} (expected ${r}), reach`, b);
  return pass;
}
