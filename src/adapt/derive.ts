import { ONE_EURO_MIN_CUTOFF } from "../config";
import type { MotionProfile } from "../tracking/calibration/motion";
import { loadMotion } from "../tracking/calibration/motion";
import type { Distribution } from "../tracking/calibration/derive";
import { loadProfile } from "../tracking/calibration/storage";

/**
 * Per-person adaptation of the Control surface (PRD v2 scope item 4, spec §4).
 *
 * EVERY constant below is a starting hypothesis, not a settled value. Each gets measured
 * on replay (benchmark under the adaptive vs. fixed condition) before it is claimed to
 * help, and the result is recorded in CLAUDE.md §5 the way the calibration margins were.
 *
 * Derived on demand from what calibration stored (attune.motion + the pinch summary in
 * air-draw.calibration), never persisted itself: a rule change then re-derives every
 * existing user's profile with no migration and no re-capture.
 */
export interface AdaptProfile {
  /** One Euro minCutoff, Hz. Lower = more smoothing. */
  minCutoff: number;
  /** The comfortable box (raw normalised frame coords) mapped onto the whole surface. */
  reach: MotionProfile["reach"];
  /** Surface units per frame unit, per axis: 1 / reach width, clamped. */
  gain: { x: number; y: number };
  /** Minimum target DIAMETER as a fraction of surface height. */
  minTarget: number;
  selection: "pinch" | "dwell";
  dwellMs: number;
}

/** Jitter anchors, frame-height units (~1px and ~5px on a 480px-tall frame). */
const J_LO = 0.002;
const J_HI = 0.01;
/** minCutoff at or above J_HI. The shipped value applies at or below J_LO. */
const MIN_CUTOFF_STEADY = ONE_EURO_MIN_CUTOFF;
const MIN_CUTOFF_JITTERY = 0.3;
const GAIN_MAX = 3;
const TARGET_MIN = 0.04;
const TARGET_MAX = 0.25;
/** Pinch open/closed median ratio below which pinch is judged too small to rely on. */
const PINCH_SEPARATION_FOR_DWELL = 2.0;
const DWELL_STEADY_MS = 600;
const DWELL_JITTERY_MS = 1200;

/** The profile with nothing measured: the full frame, shipped smoothing, pinch. */
export const DEFAULT_PROFILE: AdaptProfile = {
  minCutoff: ONE_EURO_MIN_CUTOFF,
  reach: { x0: 0, x1: 1, y0: 0, y1: 1 },
  gain: { x: 1, y: 1 },
  minTarget: TARGET_MIN,
  selection: "pinch",
  dwellMs: DWELL_STEADY_MS,
};

const clamp = (v: number, lo: number, hi: number) => Math.min(hi, Math.max(lo, v));
/** 0 at J_LO, 1 at J_HI, clamped: where this hand sits between steady and jittery. */
const jitterT = (j: number) => clamp((j - J_LO) / (J_HI - J_LO), 0, 1);

export function deriveProfile(motion: MotionProfile | null, pinch: Distribution | null): AdaptProfile {
  const selection =
    pinch && pinch.openP50 / pinch.closedP50 >= PINCH_SEPARATION_FOR_DWELL ? "pinch" : "dwell";
  if (!motion) return { ...DEFAULT_PROFILE, selection };

  const t = jitterT(motion.jitter);
  const w = motion.reach.x1 - motion.reach.x0;
  const h = motion.reach.y1 - motion.reach.y0;
  const gain = { x: clamp(1 / w, 1, GAIN_MAX), y: clamp(1 / h, 1, GAIN_MAX) };
  return {
    minCutoff: MIN_CUTOFF_STEADY + (MIN_CUTOFF_JITTERY - MIN_CUTOFF_STEADY) * t,
    reach: motion.reach,
    gain,
    // The hold's spread, magnified by the gain, is how far the cursor wanders on screen.
    // Raw p95, not post-smoothing: conservative until replay measures what smoothing removes.
    minTarget: clamp(2 * motion.p95Deviation * gain.y, TARGET_MIN, TARGET_MAX),
    selection,
    dwellMs: DWELL_STEADY_MS + (DWELL_JITTERY_MS - DWELL_STEADY_MS) * t,
  };
}

/** This user's profile from storage, or the defaults when nothing has been captured. */
export function currentProfile(): AdaptProfile {
  return deriveProfile(loadMotion(), loadProfile()?.gestures.pinch?.summary ?? null);
}

/** Desk check: the defaults path, both jitter anchors, the gain clamp and the dwell fallback. */
export function verifyAdapt(): boolean {
  const pinchOk = { openP50: 1.1, closedP50: 0.12 } as Distribution;
  const pinchWeak = { openP50: 0.4, closedP50: 0.3 } as Distribution;
  const motion = (jitter: number, w: number): MotionProfile => ({
    schema: 1, capturedAt: "", jitter, p95Deviation: jitter * 1.6,
    reach: { x0: 0.5 - w / 2, x1: 0.5 + w / 2, y0: 0.3, y1: 0.7 },
  });
  const d = deriveProfile(null, null);
  const steady = deriveProfile(motion(0.001, 0.5), pinchOk);
  const jittery = deriveProfile(motion(0.02, 0.2), pinchWeak);
  const checks: Record<string, boolean> = {
    "no data = defaults (but dwell, no pinch measured)": d.minCutoff === DEFAULT_PROFILE.minCutoff && d.gain.x === 1 && d.selection === "dwell",
    "steady hand keeps shipped smoothing": steady.minCutoff === ONE_EURO_MIN_CUTOFF && steady.dwellMs === DWELL_STEADY_MS,
    "jittery hand gets max smoothing and dwell time": Math.abs(jittery.minCutoff - MIN_CUTOFF_JITTERY) < 1e-9 && Math.abs(jittery.dwellMs - DWELL_JITTERY_MS) < 1e-9,
    "gain maps reach to surface": Math.abs(steady.gain.x - 2) < 1e-9,
    "gain is clamped": jittery.gain.x === GAIN_MAX,
    "clear pinch selects pinch": steady.selection === "pinch",
    "weak pinch selects dwell": jittery.selection === "dwell",
    "target size within bounds": jittery.minTarget <= TARGET_MAX && steady.minTarget >= TARGET_MIN,
  };
  const pass = Object.values(checks).every(Boolean);
  console.table(checks);
  console.log(`[attune] adaptation check ${pass ? "PASSED" : "FAILED"}`);
  return pass;
}
