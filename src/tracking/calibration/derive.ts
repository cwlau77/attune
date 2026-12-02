import { percentile } from "../percentile";
import type { GestureThresholds } from "../thresholds";

/** Summary of one gesture's two measured poses. Everything a current OR revised
 *  formula might read — see storage.ts, which persists this so a future formula
 *  change can re-derive without asking users to re-capture. */
export interface Distribution {
  closedP5: number;
  closedP50: number;
  closedP95: number;
  closedMax: number;
  openP5: number;
  openP50: number;
  openMin: number;
  closedN: number;
  openN: number;
}

export function summarize(closed: number[], open: number[]): Distribution {
  const c = [...closed].sort((a, b) => a - b);
  const o = [...open].sort((a, b) => a - b);
  return {
    closedP5: percentile(c, 5),
    closedP50: percentile(c, 50),
    closedP95: percentile(c, 95),
    closedMax: c[c.length - 1] ?? NaN,
    openP5: percentile(o, 5),
    openP50: percentile(o, 50),
    openMin: o[0] ?? NaN,
    closedN: c.length,
    openN: o.length,
  };
}

/**
 * Margin constants. SETTLED against the four recorded hands — see verifyFixture().
 * Re-run verifyFixture() after touching any of them; that is what they are for.
 *
 * M_OPEN is the delicate one. It is applied to the open pose's 5th percentile (a raw
 * minimum is one tracking glitch from garbage), but the constraint it must satisfy is
 * the worst-case open MINIMUM. At 0.70 the left hand derives on = 0.260 against a
 * recorded open minimum of 0.254 — a relaxed hand would false-engage. 0.65 gives
 * 0.242 and clears it.
 */
const M_CLOSED = 1.15;
const M_OPEN = 0.65;
const M_OFF = 1.05;
const GAP_FRACTION = 0.4;
const M_HARD = 1.17;

/**
 * One formula for every threshold gesture. Low ratio means engaged.
 *
 * The min/max pair is load-bearing and must not be simplified to a midpoint. Pinch's
 * closed and open distributions genuinely OVERLAP (left closed p95 0.381 against left
 * open p5 0.372), so its release is pinned by the closed p95; fist's have a clean gap
 * (1.003 to 2.512), so its release comes from the gap interpolation. A midpoint rule
 * works for fist and produces a broken pinch.
 */
export function derive(d: Distribution, hasHardRelease: boolean): GestureThresholds {
  const on = Math.min(d.closedP95 * M_CLOSED, d.openP5 * M_OPEN);
  const off = Math.max(
    d.closedP95 * M_OFF,
    d.closedP95 + (d.openP5 - d.closedP95) * GAP_FRACTION,
  );
  const t: GestureThresholds = { on, off };
  // Floored at off: a steady static pinch has a tiny closedMax (~0.15), which put hard far
  // BELOW off and failed validation on every clean capture. The fixture's drawing-motion
  // maxima (~0.5) clear the floor, so its derived values are unchanged.
  if (hasHardRelease) t.hard = Math.max(d.closedMax, off) * M_HARD;
  return t;
}

export type FailureCode = "presence" | "unsteady" | "separation";

/** Fraction of a capture window's frames that must have had a hand in them. */
export const MIN_PRESENCE = 0.8;
/**
 * Reject a capture whose closed pose was still moving. Set against the recorded data:
 * closed p95/p50 is 1.43 (pinch left), 1.82 (pinch right) and ~1.01 (fist), so 2.5
 * rejects a mid-transition window without rejecting a legitimate hold. The right hand's
 * 1.82 is the closest legitimate case to the limit — do not tighten without checking it.
 */
export const MAX_SPREAD = 2.5;
/** The open pose must sit clearly above the closed one, or nothing was really done. */
export const MIN_SEPARATION = 1.3;

/** Returns the failure code, or null if the capture is usable. Messages live in the
 *  descriptor and the UI, because the "you didn't really do it" copy is gesture-specific. */
export function validate(
  d: Distribution,
  presenceRatio: number,
  t: GestureThresholds,
): FailureCode | null {
  if (presenceRatio < MIN_PRESENCE) return "presence";
  if (!Number.isFinite(d.closedP50) || !Number.isFinite(d.openP50)) return "presence";
  if (d.closedP95 > d.closedP50 * MAX_SPREAD) return "unsteady";
  if (!(d.openP50 > d.closedP50 * MIN_SEPARATION)) return "separation";
  // verifyFixture() checks this on all four recorded hands; a real capture must clear it
  // too, and this is the direction that matters. `on` is derived from the open pose's p5
  // — a robust statistic — but the operative constraint is the open pose's WORST case,
  // and a short static capture's p5 sits much closer to its median than the 8392-sample
  // drawing-motion distributions the margins were settled against. The derived `on`
  // therefore runs systematically hotter than the fixture predicts. An `on` derived too
  // LOW fails to fire, times out and rolls back — caught. An `on` derived too HIGH fires
  // instantly on a resting hand and gets persisted, leaving the user drawing spurious
  // strokes forever, where the shipped default would not have.
  if (!(t.on < d.openMin)) return "separation";
  if (!(t.off > t.on)) return "separation";
  // A typical open hand must release. The pinch's `off` may sit inside the open pose's
  // lower tail (the distributions overlap), but never above its median: a capture polluted
  // by tracking glitches derived a fist that, once made, an open hand could not undo.
  if (!(t.off < d.openP50)) return "separation";
  if (t.hard !== undefined && !(t.hard > t.off)) return "separation";
  return null;
}

interface FixtureHand {
  label: string;
  hasHardRelease: boolean;
  /** The left hand was the binding constraint for BOTH gestures, so it is the hand the
   *  shipped constants were fitted to. The closeness check applies only to it — the
   *  right hand legitimately derives different values, and demanding it match a
   *  left-hand-driven compromise would be fitting to the wrong hand all over again. */
  binding: boolean;
  shipped: GestureThresholds;
  d: Distribution;
}

const N = 0; // sample counts are irrelevant to derive(); recorded windows were far larger

const FIXTURE: FixtureHand[] = [
  {
    label: "pinch Left",
    hasHardRelease: true,
    binding: true,
    shipped: { on: 0.22, off: 0.4, hard: 0.58 },
    d: { closedP5: 0.111, closedP50: 0.266, closedP95: 0.381, closedMax: 0.497,
         openP5: 0.372, openP50: 0.749, openMin: 0.254, closedN: N, openN: N },
  },
  {
    label: "pinch Right",
    hasHardRelease: true,
    binding: false,
    shipped: { on: 0.22, off: 0.4, hard: 0.58 },
    d: { closedP5: 0.057, closedP50: 0.157, closedP95: 0.285, closedMax: 0.496,
         openP5: 0.314, openP50: 0.451, openMin: 0.254, closedN: N, openN: N },
  },
  {
    label: "fist Left",
    hasHardRelease: false,
    binding: true,
    shipped: { on: 1.4, off: 1.8 },
    d: { closedP5: 0.9471, closedP50: 0.9718, closedP95: 0.9931, closedMax: 0.9931,
         openP5: 2.5115, openP50: 2.5326, openMin: 2.5115, closedN: N, openN: N },
  },
  {
    label: "fist Right",
    hasHardRelease: false,
    binding: false,
    shipped: { on: 1.4, off: 1.8 },
    d: { closedP5: 0.9356, closedP50: 0.9896, closedP95: 1.0031, closedMax: 1.0031,
         openP5: 2.7475, openP50: 2.7781, openMin: 2.7475, closedN: N, openN: N },
  },
];

const CLOSENESS = 0.25;

/**
 * Desk check for derive(). Passing is NOT "reproduces 0.22 / 0.40 / 0.58" — an exact
 * match would mean the margins were overfitted to one person, which is the disease this
 * feature cures. Passing is satisfying the same constraints those constants were chosen
 * to satisfy, on every recorded hand.
 *
 * Run after touching any margin constant: attuneCalib.verify() under ?diag.
 */
export function verifyFixture(): boolean {
  const rows: Record<string, string | number | boolean>[] = [];
  let allPass = true;

  for (const f of FIXTURE) {
    const t = derive(f.d, f.hasHardRelease);
    const checks: Record<string, boolean> = {
      "on>closedP5": t.on > f.d.closedP5,
      "on<openMin": t.on < f.d.openMin,
      "off>closedP95": t.off > f.d.closedP95,
      "ordered": t.on < t.off && (t.hard === undefined || t.hard > t.off),
      "hard>closedMax": t.hard === undefined || t.hard > f.d.closedMax,
    };
    if (f.binding) {
      checks["on≈shipped"] = Math.abs(t.on - f.shipped.on) / f.shipped.on <= CLOSENESS;
      checks["off≈shipped"] = Math.abs(t.off - f.shipped.off) / f.shipped.off <= CLOSENESS;
      if (t.hard !== undefined && f.shipped.hard !== undefined) {
        checks["hard≈shipped"] =
          Math.abs(t.hard - f.shipped.hard) / f.shipped.hard <= CLOSENESS;
      }
    }
    const failed = Object.entries(checks).filter(([, ok]) => !ok).map(([k]) => k);
    if (failed.length > 0) allPass = false;
    rows.push({
      hand: f.label,
      binding: f.binding,
      on: t.on.toFixed(4),
      off: t.off.toFixed(4),
      hard: t.hard === undefined ? "—" : t.hard.toFixed(4),
      shipped: `${f.shipped.on} / ${f.shipped.off}${f.shipped.hard ? ` / ${f.shipped.hard}` : ""}`,
      failed: failed.length === 0 ? "—" : failed.join(", "),
    });
  }

  console.table(rows);
  console.log(
    allPass
      ? "[attune] fixture check PASSED on all four recorded hands"
      : "[attune] fixture check FAILED — see the `failed` column",
  );
  return allPass;
}
