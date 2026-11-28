/**
 * ISO 9241-9 style throughput with the effective-width correction (Soukoreff & MacKenzie,
 * 2004): We = 4.133 × SD of the selection end points along the task axis, so a condition
 * that enlarges targets is still compared on what people actually hit.
 */
export interface Trial {
  /** Previous target centre (where the movement started), surface units. */
  from: { x: number; y: number };
  /** This trial's target centre. */
  to: { x: number; y: number };
  /** Where the selection happened. */
  at: { x: number; y: number };
  /** Movement time, ms. */
  mt: number;
  /** Nominal width and distance, used to group trials into conditions. */
  w: number;
  d: number;
  hit: boolean;
}

function sd(xs: number[]): number {
  const m = xs.reduce((a, b) => a + b, 0) / xs.length;
  return Math.sqrt(xs.reduce((a, b) => a + (b - m) ** 2, 0) / (xs.length - 1));
}

/** Throughput in bits/s: mean over (w, d) conditions of IDe / mean MT. NaN if too few trials. */
export function throughput(trials: Trial[]): number {
  const groups = new Map<string, Trial[]>();
  for (const t of trials) {
    const k = `${t.w}|${t.d}`;
    groups.set(k, [...(groups.get(k) ?? []), t]);
  }
  const tps: number[] = [];
  for (const g of groups.values()) {
    if (g.length < 3) continue;
    // Signed overshoot along the from→to axis, and the actual movement amplitude.
    const dx = g.map((t) => {
      const ax = t.to.x - t.from.x, ay = t.to.y - t.from.y;
      const len = Math.hypot(ax, ay);
      return ((t.at.x - t.to.x) * ax + (t.at.y - t.to.y) * ay) / len;
    });
    const we = 4.133 * sd(dx);
    const de = g.reduce((a, t, i) => a + Math.hypot(t.to.x - t.from.x, t.to.y - t.from.y) + dx[i], 0) / g.length;
    const mt = g.reduce((a, t) => a + t.mt, 0) / g.length / 1000;
    if (we > 0 && mt > 0) tps.push(Math.log2(de / we + 1) / mt);
  }
  return tps.length ? tps.reduce((a, b) => a + b, 0) / tps.length : NaN;
}

/** Desk check against a hand-computed case. */
export function verifyFitts(): boolean {
  // Four 1s movements of D = 0.5 along x, overshooting by ±0.02 alternately.
  const trials: Trial[] = [0.02, -0.02, 0.02, -0.02].map((o) => ({
    from: { x: 0, y: 0 }, to: { x: 0.5, y: 0 }, at: { x: 0.5 + o, y: 0 }, mt: 1000, w: 0.1, d: 0.5, hit: true,
  }));
  // SD(±0.02, n=4, sample) = 0.023094; We = 0.095448; De = 0.5; IDe = log2(0.5/0.095448 + 1) = 2.6412.
  const tp = throughput(trials);
  const pass = Math.abs(tp - 2.6412) < 1e-3;
  console.log(`[attune] Fitts check ${pass ? "PASSED" : "FAILED"}: ${tp.toFixed(4)} bits/s (expected 2.6412)`);
  return pass;
}
