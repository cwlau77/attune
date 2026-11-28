import type { HandInput } from "./types";
import type { GestureId, GestureThresholds } from "./thresholds";
import { defaultThresholds } from "./thresholds";
import type { Cue, Recording } from "./replay";
import { replayOffline } from "./replay";

type Thresholds = Record<GestureId, GestureThresholds>;

/** The scripted task: 30s, three pinches and two fists, separated by open hands. */
export const TASK_SCRIPT: { pose: Cue["pose"]; ms: number }[] = [
  { pose: "open", ms: 3000 }, { pose: "pinch", ms: 3000 }, { pose: "open", ms: 3000 },
  { pose: "fist", ms: 3000 }, { pose: "open", ms: 3000 }, { pose: "pinch", ms: 3000 },
  { pose: "open", ms: 3000 }, { pose: "fist", ms: 3000 }, { pose: "open", ms: 3000 },
  { pose: "pinch", ms: 3000 },
];

/** Start of each cue ignored as reaction time and the transition between poses.
 *  A hypothesis: tighten it once real recordings show how long people take. */
export const GRACE_MS = 700;
/** K1 threshold: an error rate at or below this counts as "the defaults work for them". */
const K1_RATE = 0.05;

export interface Rates {
  /** Pinch or fist cues where the gesture never engaged. */
  miss: number;
  /** Open cues where a pinch or fist engaged at any point. */
  falseActivation: number;
}

/** Scores one replayed recording against its cues. */
export function score(rec: Recording, inputs: HandInput[]): Rates {
  let gestureCues = 0, misses = 0, openCues = 0, falses = 0;
  for (const cue of rec.cues ?? []) {
    const frames = inputs.filter((_, i) => {
      const t = rec.frames[i].t;
      return t >= cue.t0 + GRACE_MS && t < cue.t1;
    });
    if (frames.length === 0) continue;
    if (cue.pose === "open") {
      openCues++;
      if (frames.some((f) => f.pinching || f.erasing)) falses++;
    } else {
      gestureCues++;
      const key = cue.pose === "pinch" ? "pinching" : "erasing";
      if (!frames.some((f) => f[key])) misses++;
    }
  }
  return {
    miss: gestureCues ? misses / gestureCues : NaN,
    falseActivation: openCues ? falses / openCues : NaN,
  };
}

const median = (xs: number[]) => {
  const s = [...xs].sort((a, b) => a - b);
  return s.length % 2 ? s[(s.length - 1) / 2] : (s[s.length / 2 - 1] + s[s.length / 2]) / 2;
};

/** "Defaults re-tuned on everyone else": the per-field median of the other people's own
 *  calibrated thresholds. A decision, not the only option — see CLAUDE.md. */
export function pooledThresholds(others: Recording[]): Thresholds {
  const pick = (id: GestureId, k: keyof GestureThresholds) => {
    const vs = others.map((r) => r.thresholds[id][k]).filter((v): v is number => v !== undefined);
    return vs.length ? median(vs) : undefined;
  };
  const build = (id: GestureId): GestureThresholds => {
    const t: GestureThresholds = { on: pick(id, "on")!, off: pick(id, "off")! };
    const hard = pick(id, "hard");
    if (hard !== undefined) t.hard = hard;
    return t;
  };
  return { pinch: build("pinch"), fist: build("fist") };
}

/** Deterministic RNG so a report is reproducible. */
function mulberry32(seed: number) {
  return () => {
    seed = (seed + 0x6d2b79f5) | 0;
    let t = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** 95% percentile-bootstrap CI of the mean of paired differences. */
export function bootstrapCI(diffs: number[], resamples = 2000, seed = 1): [number, number] {
  const rand = mulberry32(seed);
  const means = Array.from({ length: resamples }, () => {
    let sum = 0;
    for (let i = 0; i < diffs.length; i++) sum += diffs[Math.floor(rand() * diffs.length)];
    return sum / diffs.length;
  }).sort((a, b) => a - b);
  return [means[Math.floor(0.025 * resamples)], means[Math.ceil(0.975 * resamples) - 1]];
}

export interface PersonResult {
  person: string;
  shipped: Rates;
  own: Rates;
  pooled: Rates | null;
}

export interface BenchmarkReport {
  n: number;
  people: PersonResult[];
  /** K1 trips when the shipped defaults already work for nearly everyone. */
  k1: { worksWithDefaults: number; trips: boolean };
  /** Paired difference pooled − own (positive = own calibration has fewer errors). */
  k2: { miss: [number, number] | null; falseActivation: [number, number] | null; trips: boolean | null };
}

/** Leave-one-person-out over a corpus of scripted-task recordings, one per person. */
export function runBenchmark(corpus: Recording[]): BenchmarkReport {
  const tasks = corpus.filter((r) => r.cues && r.cues.length > 0);
  const shipped: Thresholds = { pinch: defaultThresholds("pinch"), fist: defaultThresholds("fist") };
  const people: PersonResult[] = tasks.map((rec, i) => {
    const others = tasks.filter((_, j) => j !== i);
    return {
      person: rec.label,
      shipped: score(rec, replayOffline(rec, null, shipped)),
      own: score(rec, replayOffline(rec, null, rec.thresholds)),
      pooled: others.length ? score(rec, replayOffline(rec, null, pooledThresholds(others))) : null,
    };
  });

  const worksWithDefaults = people.filter(
    (p) => p.shipped.miss <= K1_RATE && p.shipped.falseActivation <= K1_RATE,
  ).length;
  // PRD v2 K1: at least 7 of 8. Scaled as the same 7/8 share for other corpus sizes.
  const k1Trips = people.length >= 8 && worksWithDefaults >= Math.ceil((7 / 8) * people.length);

  const paired = people.filter((p) => p.pooled);
  const diffs = (k: keyof Rates) =>
    paired.map((p) => p.pooled![k] - p.own[k]).filter((d) => Number.isFinite(d));
  const ci = (k: keyof Rates) => (diffs(k).length >= 2 ? bootstrapCI(diffs(k)) : null);
  const miss = ci("miss");
  const falseActivation = ci("falseActivation");
  // K2 trips when neither CI is entirely above zero, i.e. own never clearly beats pooled.
  const k2Trips = miss && falseActivation ? !(miss[0] > 0) && !(falseActivation[0] > 0) : null;

  return {
    n: people.length,
    people,
    k1: { worksWithDefaults, trips: k1Trips },
    k2: { miss, falseActivation, trips: k2Trips },
  };
}

/** Desk check for the statistics, runnable without any recordings. */
export function verifyBenchmark(): boolean {
  const [lo1] = bootstrapCI([0.3, 0.2, 0.4, 0.3, 0.25, 0.35, 0.3, 0.2]);
  const [lo2, hi2] = bootstrapCI([0.3, -0.3, 0.1, -0.2, 0.2, -0.1, 0.0, -0.05]);
  const pass = lo1 > 0 && lo2 < 0 && hi2 > 0;
  console.log(`[attune] benchmark check ${pass ? "PASSED" : "FAILED"}: clear win CI low ${lo1.toFixed(3)}, mixed CI [${lo2.toFixed(3)}, ${hi2.toFixed(3)}]`);
  return pass;
}
