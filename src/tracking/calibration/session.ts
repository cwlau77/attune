import type { Landmark } from "../handTracker";
import type { HandInput } from "../types";
import type { GestureId, GestureThresholds } from "../thresholds";
import { getThresholds, setThresholds } from "../thresholds";
import type { CalibratableGesture } from "./descriptors";
import { GESTURES } from "./descriptors";
import { summarize, derive, validate } from "./derive";
import { saveGesture, markSkipped } from "./storage";

/** Valid samples per capture window. The count matches airDrawDiag.sample()'s 90-sample
 *  default, which produced the reference measurements — but these are counted per RENDER
 *  frame (~60fps), and detect() returns cached landmarks on stale frames, so a real
 *  window runs about 1.5s rather than the 3s the same count buys at the webcam's ~30fps. */
const WINDOW_SAMPLES = 90;
/** Wall-clock ceiling on a window. Reaching it means the hand was absent for most of
 *  it, which the presence check then reports. */
const WINDOW_CEILING_MS = 15000;
const TRY_IT_TIMEOUT_MS = 10000;

export type Phase = "intro" | "hold" | "tryIt" | "done";

/** UI-shaped by design: ui/calibration.ts renders this without ever touching landmarks,
 *  the same split HandInputSource keeps. */
export interface CalibrationState {
  active: boolean;
  phase: Phase;
  title: string;
  instruction: string;
  /** 0..1 for the current window; 0 when the phase has no progress to show. */
  progress: number;
  error: string | null;
  handPresent: boolean;
}

const IDLE: CalibrationState = {
  active: false, phase: "intro", title: "", instruction: "",
  progress: 0, error: null, handPresent: false,
};

export class CalibrationSession {
  private active = false;
  private phase: Phase = "intro";
  /** Indices into GESTURES, head first. A QUEUE rather than a cursor: the pinch step's
   *  fist guard rotates it, and `start(only)` restricts the run to a single entry. */
  private queue: number[] = [];
  /** The index most recently completed or rotated past, so a snapshot taken on the frame
   *  the queue empties still has a gesture to describe. */
  private lastIndex = 0;
  /** Consecutive fist-guard aborts on the current gesture; two of them rotate the queue. */
  private guardTrips = 0;
  /** Open-pose ratios, one buffer per gesture, all filled during the single intro window. */
  private open = new Map<GestureId, number[]>();
  private closed: number[] = [];
  private framesSeen = 0;
  private windowStart = 0;
  private tryItDeadline = 0;
  /** A try-it only counts once a NON-fired frame has been seen since entering the phase.
   *  Without it the pose held through the capture window is still held on the next frame,
   *  the detector engages under the freshly applied thresholds, and the step passes
   *  without the user ever performing a gesture or reading the instruction. */
  private tryItArmed = false;
  private error: string | null = null;
  private previous: GestureThresholds | null = null;

  get isActive(): boolean {
    return this.active;
  }

  /** `only` restricts the flow to one gesture — used when a stored profile is missing
   *  just one, which is what happens to every existing user when a gesture is added. */
  start(only?: GestureId): void {
    this.active = true;
    this.phase = "intro";
    const onlyIndex = only ? GESTURES.findIndex((g) => g.id === only) : -1;
    this.queue = onlyIndex >= 0 ? [onlyIndex] : GESTURES.map((_, i) => i);
    this.lastIndex = this.queue[0];
    this.guardTrips = 0;
    this.error = null;
    this.open.clear();
    for (const g of GESTURES) this.open.set(g.id, []);
    this.resetWindow();
  }

  skip(): void {
    this.rollback();
    markSkipped();
    this.active = false;
  }

  /** The gesture being calibrated. Clamps to the last one handled when the queue has just
   *  emptied, so a same-frame snapshot() after the final advance() still renders. */
  private current(): CalibratableGesture {
    return GESTURES[this.queue[0] ?? this.lastIndex];
  }

  private resetWindow(): void {
    this.closed = [];
    this.framesSeen = 0;
    this.windowStart = 0;
  }

  /** Restores the thresholds that were live before a failed try-it. */
  private rollback(): void {
    if (this.previous && this.phase === "tryIt") {
      setThresholds(this.current().id, this.previous);
    }
    this.previous = null;
  }

  update(landmarks: Landmark[] | null, input: HandInput, nowMs: number): CalibrationState {
    if (!this.active) return IDLE;
    if (this.windowStart === 0) this.windowStart = nowMs;

    const g = this.current();
    const present = landmarks !== null;

    if (this.phase === "intro" || this.phase === "hold") {
      this.framesSeen++;
      if (landmarks) {
        if (this.phase === "intro") {
          for (const other of GESTURES) this.open.get(other.id)!.push(other.ratio(landmarks));
        } else {
          this.closed.push(g.ratio(landmarks));
        }
      }
      const collected = this.phase === "intro" ? this.open.get(g.id)!.length : this.closed.length;
      const timedOut = nowMs - this.windowStart > WINDOW_CEILING_MS;

      if (collected >= WINDOW_SAMPLES || timedOut) {
        if (this.phase === "intro") {
          if (collected < WINDOW_SAMPLES) {
            this.error = "I lost sight of your hand — keep it in view of the camera.";
            for (const other of GESTURES) this.open.set(other.id, []);
            this.resetWindow();
          } else {
            this.error = null;
            this.phase = "hold";
            this.resetWindow();
          }
        } else {
          this.finishHold(g, nowMs);
        }
      }
      return this.snapshot(present, collected / WINDOW_SAMPLES);
    }

    if (this.phase === "tryIt") {
      // Guard: in a closed fist the thumb crosses the curled fingers, so a hand can read
      // as a fist while trying to pinch — and fist takes strict precedence, so the pinch
      // never surfaces. Report that specifically rather than as a generic non-fire.
      if (g.id === "pinch" && input.erasing) {
        this.rollback();
        this.guardTrips++;
        if (this.guardTrips >= 2 && this.queue.length > 1) {
          // ROTATE, do not keep retrying. HandInputSource feeds the pinch detector null
          // while erasing, so a hand that reads as a fist under the DEFAULT fist
          // threshold can never make input.pinching true: capture, abort, capture,
          // abort, forever. The only exit would be Skip, which leaves the user on the
          // defaults that already do not work for them — precisely the population this
          // feature exists to serve. Calibrating their fist first lifts the fist
          // threshold off their resting hand, after which pinch becomes reachable.
          this.lastIndex = this.queue[0];
          this.queue.push(this.queue.shift()!);
          this.guardTrips = 0;
          this.error =
            "Your hand keeps reading as a closed fist, so let's set up the fist first — we'll come back to the pinch.";
        } else {
          this.error =
            "Your hand is reading as a closed fist. Open it, then pinch just thumb and index finger.";
        }
        this.phase = "hold";
        this.resetWindow();
        return this.snapshot(present, 0);
      }

      const fired = g.fired(input);
      if (!fired) this.tryItArmed = true;

      if (fired && this.tryItArmed) {
        this.previous = null;
        saveGesture(g.id, {
          ratioVersion: g.ratioVersion,
          thresholds: { ...getThresholds(g.id) },
          summary: summarize(this.closed, this.open.get(g.id)!),
        });
        this.advance();
      } else if (nowMs > this.tryItDeadline) {
        // Also the exit for a pose held unbroken from the capture window: never armed,
        // so it never accepts, and the timeout sends it back for a fresh measurement.
        this.rollback();
        this.error = "That didn't register — let's measure it again.";
        this.phase = "hold";
        this.resetWindow();
      }
      return this.snapshot(present, 0);
    }

    return this.snapshot(present, 0);
  }

  private finishHold(g: CalibratableGesture, nowMs: number): void {
    const presenceRatio = this.framesSeen > 0 ? this.closed.length / this.framesSeen : 0;
    const d = summarize(this.closed, this.open.get(g.id)!);
    const t = derive(d, g.hasHardRelease);
    const failure = validate(d, presenceRatio, t);

    if (failure === "presence") {
      this.error = "I lost sight of your hand — keep it in view of the camera.";
      this.resetWindow();
      return;
    }
    if (failure === "unsteady") {
      this.error = "Your hand was still moving — hold the pose steady.";
      this.resetWindow();
      return;
    }
    if (failure === "separation") {
      this.error = g.separationHint;
      this.resetWindow();
      return;
    }

    // Applied BEFORE the try-it so the try-it exercises the real composed signal.
    // Rolled back if it fails.
    this.previous = { ...getThresholds(g.id) };
    setThresholds(g.id, t);
    this.error = null;
    this.phase = "tryIt";
    // The hold pose is still being held on the next frame; require a release first.
    this.tryItArmed = false;
    this.tryItDeadline = nowMs + TRY_IT_TIMEOUT_MS;
  }

  private advance(): void {
    this.guardTrips = 0;
    const finished = this.queue.shift();
    if (finished !== undefined) this.lastIndex = finished;
    if (this.queue.length === 0) {
      this.phase = "done";
      this.active = false;
      return;
    }
    this.error = null;
    this.phase = "hold";
    this.resetWindow();
  }

  private snapshot(handPresent: boolean, progress: number): CalibrationState {
    const g = this.current();
    const instruction =
      this.phase === "intro"
        ? "Hold your hand up, open and relaxed, palm toward the camera."
        : this.phase === "tryIt"
          ? g.tryItInstruction
          : g.holdInstruction;
    return {
      active: this.active,
      phase: this.phase,
      title: this.phase === "intro" ? "Setting up" : g.label,
      instruction,
      progress: Math.max(0, Math.min(1, progress)),
      error: this.error,
      handPresent,
    };
  }
}
