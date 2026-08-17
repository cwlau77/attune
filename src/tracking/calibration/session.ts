import type { Landmark } from "../handTracker";
import type { HandInput } from "../types";
import type { GestureThresholds } from "../thresholds";
import { getThresholds, setThresholds } from "../thresholds";
import { GESTURES } from "./descriptors";
import { summarize, derive, validate } from "./derive";
import { saveGesture, markSkipped } from "./storage";

/** Valid samples per capture window: ~3s at the webcam's ~30fps, matching the
 *  airDrawDiag.sample() default that produced the reference measurements. */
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
  private index = 0;
  /** Open-pose ratios, one buffer per gesture, all filled during the single intro window. */
  private open = new Map<string, number[]>();
  private closed: number[] = [];
  private framesSeen = 0;
  private windowStart = 0;
  private tryItDeadline = 0;
  private error: string | null = null;
  private previous: GestureThresholds | null = null;

  get isActive(): boolean {
    return this.active;
  }

  /** `only` restricts the flow to one gesture — used when a stored profile is missing
   *  just one, which is what happens to every existing user when a gesture is added. */
  start(only?: string): void {
    this.active = true;
    this.phase = "intro";
    this.index = only ? GESTURES.findIndex((g) => g.id === only) : 0;
    if (this.index < 0) this.index = 0;
    this.open.clear();
    for (const g of GESTURES) this.open.set(g.id, []);
    this.resetWindow();
  }

  skip(): void {
    this.rollback();
    markSkipped();
    this.active = false;
  }

  retry(): void {
    this.error = null;
    this.phase = "hold";
    this.resetWindow();
  }

  private resetWindow(): void {
    this.closed = [];
    this.framesSeen = 0;
    this.windowStart = 0;
  }

  /** Restores the thresholds that were live before a failed try-it. */
  private rollback(): void {
    if (this.previous && this.phase === "tryIt") {
      setThresholds(GESTURES[this.index].id, this.previous);
    }
    this.previous = null;
  }

  update(landmarks: Landmark[] | null, input: HandInput, nowMs: number): CalibrationState {
    if (!this.active) return IDLE;
    if (this.windowStart === 0) this.windowStart = nowMs;

    const g = GESTURES[this.index];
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
        this.error = "Your hand is reading as a closed fist. Open it, then pinch just thumb and index finger.";
        this.phase = "hold";
        this.resetWindow();
      } else if (g.fired(input)) {
        this.previous = null;
        saveGesture(g.id, {
          ratioVersion: g.ratioVersion,
          thresholds: { ...getThresholds(g.id) },
          summary: summarize(this.closed, this.open.get(g.id)!),
        });
        this.advance();
      } else if (nowMs > this.tryItDeadline) {
        this.rollback();
        this.error = "That didn't register — let's measure it again.";
        this.phase = "hold";
        this.resetWindow();
      }
      return this.snapshot(present, 0);
    }

    return this.snapshot(present, 0);
  }

  private finishHold(g: (typeof GESTURES)[number], nowMs: number): void {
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
    this.tryItDeadline = nowMs + TRY_IT_TIMEOUT_MS;
  }

  private advance(): void {
    this.index++;
    if (this.index >= GESTURES.length) {
      this.phase = "done";
      this.active = false;
      return;
    }
    this.error = null;
    this.phase = "hold";
    this.resetWindow();
  }

  private snapshot(handPresent: boolean, progress: number): CalibrationState {
    const g = GESTURES[Math.min(this.index, GESTURES.length - 1)];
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
