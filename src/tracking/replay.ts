import type { HandTracker, Landmark } from "./landmarks";
import type { HandInput } from "./types";
import { HandInputSource } from "./handInput";
import type { GestureId, GestureThresholds } from "./thresholds";
import { getThresholds, setThresholds } from "./thresholds";

/**
 * One RENDER frame. `lm` omitted means detect() returned its cached result (the webcam had
 * not produced a new frame); null means no hand. Stale frames are kept as bare timestamps
 * so offline replay calls HandInputSource exactly as the live loop did — the filters and
 * debounces are time-based and run every render frame. Anything MEASURING the hand must
 * use fresh frames only (`lm !== undefined`), or it double-counts samples.
 */
export interface RecordedFrame {
  t: number;
  lm?: Landmark[] | null;
  hand?: string | null;
  /** MediaPipe's metric 3D world landmarks (metres, hand-centred) on fresh frames. Recorded
   *  so depth-aware calibration methods can be tested on the corpus later; unused today. */
  w?: Landmark[] | null;
  /** What the live pipeline produced this frame; the reference replay is checked against. */
  input: HandInput;
}

/** A scripted-task cue: the pose the person was asked to hold between t0 and t1. */
export interface Cue {
  t0: number;
  t1: number;
  pose: "open" | "pinch" | "fist";
  /** What the person was shown, e.g. "Pinch, and move your hand around". */
  text?: string;
}

export interface Recording {
  version: 1;
  label: string;
  /** Present on scripted-task recordings; the benchmark scores against these. */
  cues?: Cue[];
  recordedAt: string;
  /** Live thresholds at record time; replay applies them so the gestures resolve the same. */
  thresholds: Record<GestureId, GestureThresholds>;
  /** Labelled moments, e.g. calibration phase changes. When a recording includes the
   *  calibration itself, its raw capture can be re-run through any future calibration method. */
  marks?: { t: number; label: string }[];
  frames: RecordedFrame[];
}

export interface Jitter {
  hz: number;
  /** Normalised landmark units (fraction of frame width/height). */
  amplitude: number;
}

/** Adds the same sinusoid to every landmark's x and y. Returns a copy; never mutates. */
export function applyJitter(lm: Landmark[], tMs: number, j: Jitter): Landmark[] {
  const d = j.amplitude * Math.sin((2 * Math.PI * j.hz * tMs) / 1000);
  return lm.map((p) => ({ x: p.x + d, y: p.y + d, z: p.z }));
}

const snapshot = (input: HandInput): HandInput => ({ ...input, tip: { ...input.tip } });

export class Recorder {
  private rec: Recording | null = null;
  private until = 0;

  get active(): boolean {
    return this.rec !== null;
  }

  /** `ms` Infinity records until stop(). */
  start(label: string, ms: number, nowMs: number): void {
    this.rec = {
      version: 1,
      label,
      recordedAt: new Date().toISOString(),
      thresholds: { pinch: { ...getThresholds("pinch") }, fist: { ...getThresholds("fist") } },
      marks: [],
      frames: [],
    };
    this.until = nowMs + ms;
  }

  mark(nowMs: number, label: string): void {
    this.rec?.marks!.push({ t: nowMs, label });
  }

  /** Ends the recording on the next push(), which returns it. */
  stop(): void {
    this.until = -Infinity;
  }

  /** Call once per render frame while active. Returns the finished recording on the last frame. */
  push(
    nowMs: number,
    landmarks: Landmark[] | null,
    fresh: boolean,
    hand: string | null,
    input: HandInput,
    world: Landmark[] | null = null,
  ): Recording | null {
    if (!this.rec) return null;
    const frame: RecordedFrame = { t: nowMs, input: snapshot(input) };
    if (fresh || landmarks === null) {
      frame.lm = landmarks;
      frame.hand = hand;
      if (world) frame.w = world;
    }
    // Thresholds can change mid-recording when it includes calibration; replay needs the
    // ones live at the END (the task part), and the marks say when they changed.
    this.rec.thresholds = { pinch: { ...getThresholds("pinch") }, fist: { ...getThresholds("fist") } };
    this.rec.frames.push(frame);
    if (nowMs < this.until) return null;
    const done = this.rec;
    this.rec = null;
    return done;
  }
}

/** Plays a recording through the live loop in real time, in place of the webcam tracker. */
export class ReplayTracker implements HandTracker {
  private frames: RecordedFrame[] = [];
  private i = 0;
  private offset = NaN;
  private last: Landmark[] | null = null;
  private lastHand: string | null = null;
  private lastWorld: Landmark[] | null = null;
  private wasFresh = false;
  jitter: Jitter | null = null;

  get loaded(): boolean {
    return this.frames.length > 0;
  }

  load(rec: Recording): void {
    this.frames = rec.frames;
    this.i = 0;
    this.offset = NaN;
    this.last = null;
    this.lastHand = null;
  }

  stop(): void {
    this.frames = [];
  }

  detect(_video: HTMLVideoElement, nowMs: number): Landmark[] | null {
    if (Number.isNaN(this.offset)) this.offset = nowMs - this.frames[0].t;
    const t = nowMs - this.offset;
    this.wasFresh = false;
    while (this.i < this.frames.length && this.frames[this.i].t <= t) {
      const f = this.frames[this.i++];
      if (f.lm !== undefined) {
        this.last = f.lm;
        this.lastHand = f.hand ?? null;
        this.lastWorld = f.w ?? null;
        this.wasFresh = true;
      }
    }
    // Past the end the hand is gone, so an active stroke ends instead of freezing.
    if (this.i >= this.frames.length) this.last = null;
    return this.last && this.jitter ? applyJitter(this.last, t, this.jitter) : this.last;
  }

  get handedness(): string | null {
    return this.last ? this.lastHand : null;
  }

  get fresh(): boolean {
    return this.wasFresh;
  }

  get world(): Landmark[] | null {
    return this.last ? this.lastWorld : null;
  }
}

/** Runs a recording through a FRESH HandInputSource, frame by frame at recorded times.
 *  Deterministic and fast; the benchmark runner builds on this. */
export function replayOffline(
  rec: Recording,
  jitter: Jitter | null = null,
  thresholds: Record<GestureId, GestureThresholds> = rec.thresholds,
): HandInput[] {
  const saved = { pinch: { ...getThresholds("pinch") }, fist: { ...getThresholds("fist") } };
  setThresholds("pinch", thresholds.pinch);
  setThresholds("fist", thresholds.fist);
  try {
    const source = new HandInputSource();
    let last: Landmark[] | null = null;
    return rec.frames.map((f) => {
      if (f.lm !== undefined) last = f.lm;
      const lm = last && jitter ? applyJitter(last, f.t, jitter) : last;
      return snapshot(source.update(lm, f.t));
    });
  } finally {
    setThresholds("pinch", saved.pinch);
    setThresholds("fist", saved.fist);
  }
}

/** Live and replay start from different filter state (the live source has history), so
 *  frames are compared only after this warm-up. */
const WARMUP_MS = 1000;
/** Scene units. The One Euro filters converge geometrically, so a tiny residual remains. */
const TIP_TOLERANCE = 1e-3;

/** Done-when check 1: replay reproduces the live HandInput sequence. */
export function verifyReplay(rec: Recording): boolean {
  const out = replayOffline(rec);
  // A recording that includes calibration ran on other thresholds until it ended; compare after.
  const calibEnd = rec.marks?.filter((m) => m.label === "calibration end").at(-1)?.t;
  const t0 = calibEnd ?? rec.frames[0]?.t ?? 0;
  let compared = 0;
  let mismatches = 0;
  rec.frames.forEach((f, i) => {
    if (f.t - t0 < WARMUP_MS) return;
    compared++;
    const a = f.input;
    const b = out[i];
    const same =
      a.present === b.present &&
      a.pinching === b.pinching &&
      a.drawing === b.drawing &&
      a.erasing === b.erasing &&
      (!a.present ||
        (Math.abs(a.tip.x - b.tip.x) < TIP_TOLERANCE &&
          Math.abs(a.tip.y - b.tip.y) < TIP_TOLERANCE &&
          Math.abs(a.tip.z - b.tip.z) < TIP_TOLERANCE));
    if (!same) mismatches++;
  });
  const pass = compared > 0 && mismatches === 0;
  console.log(`[attune] replay check ${pass ? "PASSED" : "FAILED"}: ${mismatches} of ${compared} frames differ`);
  return pass;
}

/** Done-when check 3: an injected jitter is recovered from the replayed landmarks.
 *  Frequency is checked here ONLY as an internal self-test; it is never shown to a user. */
export function verifyJitter(): boolean {
  const j: Jitter = { hz: 6, amplitude: 0.01 };
  const still: Landmark[] = Array.from({ length: 21 }, () => ({ x: 0.5, y: 0.5, z: 0 }));
  // A synthetic still hand at the webcam's ~30fps for 5s.
  const xs = Array.from({ length: 150 }, (_, k) => applyJitter(still, k * 33.33, j)[0].x);
  const mean = xs.reduce((a, b) => a + b, 0) / xs.length;
  const amplitude = (Math.max(...xs) - Math.min(...xs)) / 2;
  let crossings = 0;
  for (let k = 1; k < xs.length; k++) if (xs[k - 1] - mean < 0 !== xs[k] - mean < 0) crossings++;
  const hz = crossings / 2 / (((xs.length - 1) * 33.33) / 1000);
  const pass = Math.abs(amplitude - j.amplitude) < 0.1 * j.amplitude && Math.abs(hz - j.hz) < 1;
  console.log(
    `[attune] jitter check ${pass ? "PASSED" : "FAILED"}: amplitude ${amplitude.toFixed(4)} (injected ${j.amplitude})`,
  );
  return pass;
}
