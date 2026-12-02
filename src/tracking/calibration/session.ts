import type { Landmark } from "../landmarks";
import type { HandInput } from "../types";
import type { GestureId, GestureThresholds } from "../thresholds";
import { getThresholds, setThresholds } from "../thresholds";
import type { CalibratableGesture } from "./descriptors";
import { GESTURES } from "./descriptors";
import { summarize, derive, validate, MIN_SEPARATION, MIN_PRESENCE } from "./derive";
import { saveGesture, markSkipped } from "./storage";
import type { Point } from "./motion";
import { median } from "../median";
import { PINCH_MEDIAN_WINDOW } from "../../config";
import { tipPoint, summarizeStill, summarizeSweep, saveMotion, MAX_STILL_P95, MIN_REACH_W, MIN_REACH_H } from "./motion";

/** Intro and hold window length, wall-clock, sampling FRESH webcam frames only. It used to
 *  be 90 samples counted per render frame (~60fps), but detect() returns cached landmarks
 *  between webcam frames, so every frame was counted about twice. 1.5s is what that count
 *  ran to, so setup takes as long as before; each webcam frame now counts once (~45 at 30fps). */
const HOLD_MS = 1500;
/** Fewer fresh hand frames than this in a window reads as "lost sight", whatever the ratio. */
const MIN_WINDOW_SAMPLES = 15;
const TRY_IT_TIMEOUT_MS = 10000;
/** How long the hand must stay in the pose before a capture window starts. Without a gate
 *  a hold captured the transition from the previous pose, failed, restarted mid-transition,
 *  and looped. "In the pose" for a hold means the ratio sits clearly below this person's
 *  own open-hand median (measured by the intro), which needs no thresholds yet. */
const READY_MS = 500;
/** Hold-still and sweep durations, in wall-clock time over fresh webcam frames. */
const STILL_MS = 3000;
const SWEEP_MS = 5000;
/** Out of the pose for less than this still counts as in it, before and during a window. */
const POSE_GRACE_MS = 250;
/** Waiting this long for a pinch or fist that never reads as one shows the step's hint. */
const STUCK_MS = 6000;
const LOST = "I lost sight of your hand — keep it in view of the camera.";

export type Phase = "intro" | "hold" | "tryIt" | "still" | "sweep" | "done";
type CapturePhase = Exclude<Phase, "tryIt" | "done">;
const CAPTURE_MS: Record<CapturePhase, number> = { intro: HOLD_MS, hold: HOLD_MS, still: STILL_MS, sweep: SWEEP_MS };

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
  /** True during the settle delay at the start of a capture window: nothing is measured yet. */
  settling: boolean;
}

const IDLE: CalibrationState = {
  active: false, phase: "intro", title: "", instruction: "",
  progress: 0, error: null, handPresent: false, settling: false,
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
  /** When the capture window began; 0 while still waiting for the hand to get into the pose. */
  private windowStart = 0;
  /** When the hand most recently entered the pose; 0 when it is out of it. */
  private readySince = 0;
  /** Last frame the hand was in the pose; brief gaps under POSE_GRACE_MS are bridged. */
  private lastInPose = 0;
  /** When this phase started waiting for the pose; drives the stuck hint. */
  private waitSince = 0;
  /** Per gesture, the ratio a hold must read below to count as "in the pose": this person's
   *  intro open-hand median ÷ MIN_SEPARATION. Set once when the intro finishes. */
  private poseLimit = new Map<GestureId, number>();
  /** Last few raw ratios per gesture, every render frame, cleared when the hand is lost:
   *  the same median filter the detectors threshold on, so calibration measures the signal
   *  its thresholds will be applied to. Raw samples let one tracking glitch (a pinch that
   *  reads open for a frame) into the closed distribution and fail the hold as "unsteady". */
  private recent = new Map<GestureId, number[]>();
  private tryItDeadline = 0;
  /** A try-it only counts once a NON-fired frame has been seen since entering the phase.
   *  Without it the pose held through the capture window is still held on the next frame,
   *  the detector engages under the freshly applied thresholds, and the step passes
   *  without the user ever performing a gesture or reading the instruction. */
  private tryItArmed = false;
  private error: string | null = null;
  private previous: GestureThresholds | null = null;
  /** A full run (not `start(only)`) ends with the hold-still and sweep captures. */
  private fullRun = false;
  /** Tip positions on fresh frames, for the still and sweep captures. */
  private points: Point[] = [];
  private stillResult: ReturnType<typeof summarizeStill> | null = null;

  get isActive(): boolean {
    return this.active;
  }

  /** `only` restricts the flow to one gesture — used when a stored profile is missing
   *  just one, which is what happens to every existing user when a gesture is added. */
  start(only?: GestureId): void {
    this.active = true;
    const onlyIndex = only ? GESTURES.findIndex((g) => g.id === only) : -1;
    this.queue = onlyIndex >= 0 ? [onlyIndex] : GESTURES.map((_, i) => i);
    this.fullRun = onlyIndex < 0;
    this.stillResult = null;
    this.lastIndex = this.queue[0];
    this.guardTrips = 0;
    this.error = null;
    this.open.clear();
    for (const g of GESTURES) this.open.set(g.id, []);
    this.poseLimit.clear();
    this.enter("intro");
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
    this.points = [];
    this.framesSeen = 0;
    this.windowStart = 0;
    this.readySince = 0;
    this.lastInPose = 0;
  }

  /** Moves to a phase with a fresh window. The error is left for the caller to set. */
  private enter(phase: Phase): void {
    this.phase = phase;
    this.waitSince = 0;
    this.resetWindow();
  }

  /** Restores the thresholds that were live before a failed try-it. */
  private rollback(): void {
    if (this.previous && this.phase === "tryIt") {
      setThresholds(this.current().id, this.previous);
    }
    this.previous = null;
  }

  /** Is the hand in this phase's pose? Needs no thresholds: a hold compares against this
   *  person's own open-hand median from the intro; hold-still only needs an open hand. */
  private inPose(landmarks: Landmark[] | null, input: HandInput): boolean {
    if (landmarks === null) return false;
    if (this.phase === "hold") return this.smoothed(this.current()) < this.poseLimit.get(this.current().id)!;
    if (this.phase === "still") return !input.pinching && !input.erasing;
    return true;
  }

  /** `fresh` is false when the tracker returned cached landmarks; captures sample fresh
   *  frames only, so each webcam frame counts once. */
  update(landmarks: Landmark[] | null, input: HandInput, nowMs: number, fresh = true): CalibrationState {
    if (!this.active) return IDLE;
    const present = landmarks !== null;
    for (const g of GESTURES) {
      const w = this.recent.get(g.id) ?? [];
      if (landmarks) w.push(g.ratio(landmarks));
      else w.length = 0;
      if (w.length > PINCH_MEDIAN_WINDOW) w.shift();
      this.recent.set(g.id, w);
    }
    if (this.phase === "tryIt") return this.tryIt(present, input, nowMs);
    if (this.phase === "done") return this.snapshot(present, 0);

    // In the pose, give or take one noisy frame. Without the grace a single impulsive ratio
    // (the pinch ratio spikes when tracking wobbles) restarted the READY_MS wait, which is
    // what made captures feel random about when they began.
    if (this.inPose(landmarks, input)) this.lastInPose = nowMs;
    const holding = this.lastInPose > 0 && nowMs - this.lastInPose <= POSE_GRACE_MS;

    if (this.windowStart === 0) {
      if (this.waitSince === 0) this.waitSince = nowMs;
      if (!holding) {
        this.readySince = 0;
        // A hand that never reaches the pose used to wait forever with no reason given.
        if (this.phase === "hold" && present && nowMs - this.waitSince > STUCK_MS) this.error = this.current().separationHint;
        return this.snapshot(present, 0, true);
      }
      if (this.readySince === 0) this.readySince = nowMs;
      if (nowMs - this.readySince < READY_MS) return this.snapshot(present, 0, true);
      this.windowStart = nowMs;
    } else if (!holding && this.phase !== "sweep") {
      // Left the pose mid-window: start over quietly rather than measure the transition and
      // fail 1.5s later. The sweep is exempt: it moves to the frame's edges by design.
      this.resetWindow();
      return this.snapshot(present, 0, true);
    }

    if (fresh) {
      this.framesSeen++;
      if (landmarks) this.sample(landmarks);
    }
    const progress = (nowMs - this.windowStart) / CAPTURE_MS[this.phase];
    if (progress >= 1) this.finishWindow(nowMs);
    return this.snapshot(present, progress);
  }

  private smoothed(g: CalibratableGesture): number {
    return median(this.recent.get(g.id)!);
  }

  private sample(landmarks: Landmark[]): void {
    if (this.phase === "intro") for (const g of GESTURES) this.open.get(g.id)!.push(this.smoothed(g));
    else if (this.phase === "hold") this.closed.push(this.smoothed(this.current()));
    else this.points.push(tipPoint(landmarks));
  }

  private finishWindow(nowMs: number): void {
    this.waitSince = 0; // the stuck hint counts from the last finished window
    if (this.phase === "intro") this.finishIntro();
    else if (this.phase === "hold") this.finishHold(this.current(), nowMs);
    else this.finishMotion();
  }

  private finishIntro(): void {
    const collected = this.open.get(GESTURES[0].id)!.length;
    const presence = this.framesSeen > 0 ? collected / this.framesSeen : 0;
    if (presence < MIN_PRESENCE || collected < MIN_WINDOW_SAMPLES) {
      this.error = LOST;
      for (const g of GESTURES) this.open.set(g.id, []);
      this.resetWindow();
      return;
    }
    for (const g of GESTURES) this.poseLimit.set(g.id, summarize([], this.open.get(g.id)!).openP50 / MIN_SEPARATION);
    this.enter("hold");
  }

  private tryIt(present: boolean, input: HandInput, nowMs: number): CalibrationState {
    const g = this.current();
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
        this.enter("hold");
        this.error =
          "Your hand keeps reading as a closed fist, so let's set up the fist first — we'll come back to the pinch.";
      } else {
        this.enter("hold");
        this.error = "Your hand is reading as a closed fist. Open it, then pinch just thumb and index finger.";
      }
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
      console.warn(`[attune] calibration ${g.id} try-it timed out (armed ${this.tryItArmed})`);
      this.rollback();
      this.enter("hold");
      this.error = "That didn't register — let's measure it again.";
    }
    return this.snapshot(present, 0);
  }

  private finishHold(g: CalibratableGesture, nowMs: number): void {
    const presenceRatio =
      this.framesSeen > 0 && this.closed.length >= MIN_WINDOW_SAMPLES ? this.closed.length / this.framesSeen : 0;
    const d = summarize(this.closed, this.open.get(g.id)!);
    const t = derive(d, g.hasHardRelease);
    const failure = validate(d, presenceRatio, t);
    if (failure) {
      const r = (x: number) => +x.toFixed(3);
      console.warn(
        `[attune] calibration ${g.id} hold failed: ${failure}, presence ${r(presenceRatio)}, ` +
          `closed p50 ${r(d.closedP50)} p95 ${r(d.closedP95)} n ${d.closedN}, ` +
          `open p5 ${r(d.openP5)} p50 ${r(d.openP50)} min ${r(d.openMin)} n ${d.openN}, ` +
          `derived on ${r(t.on)} off ${r(t.off)}`,
      );
    }

    if (failure === "presence") {
      this.error = LOST;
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
    this.enter("tryIt");
    // The hold pose is still being held on the next frame; require a release first.
    this.tryItArmed = false;
    this.tryItDeadline = nowMs + TRY_IT_TIMEOUT_MS;
  }

  private advance(): void {
    this.guardTrips = 0;
    const finished = this.queue.shift();
    if (finished !== undefined) this.lastIndex = finished;
    if (this.queue.length === 0) {
      if (this.fullRun) {
        this.error = null;
        this.enter("still");
        return;
      }
      this.phase = "done";
      this.active = false;
      return;
    }
    this.error = null;
    this.enter("hold");
  }

  private finishMotion(): void {
    const presence = this.framesSeen > 0 ? this.points.length / this.framesSeen : 0;
    if (presence < MIN_PRESENCE || this.points.length < 10) {
      this.error = LOST;
      this.resetWindow();
      return;
    }
    if (this.phase === "still") {
      const s = summarizeStill(this.points);
      if (s.p95Deviation > MAX_STILL_P95) {
        console.warn(`[attune] calibration still failed: p95 ${s.p95Deviation.toFixed(3)}`);
        this.error = "Your hand moved a lot — rest it in one place and let it settle.";
        this.resetWindow();
        return;
      }
      this.stillResult = s;
      this.error = null;
      this.enter("sweep");
      return;
    }
    const reach = summarizeSweep(this.points);
    if (reach.x1 - reach.x0 < MIN_REACH_W || reach.y1 - reach.y0 < MIN_REACH_H) {
      console.warn(`[attune] calibration sweep failed: box ${JSON.stringify(reach)}`);
      this.error = "Move your hand a little further around the area you can reach comfortably.";
      this.resetWindow();
      return;
    }
    saveMotion({ ...this.stillResult!, reach });
    this.phase = "done";
    this.active = false;
  }

  private snapshot(handPresent: boolean, progress: number, settling = false): CalibrationState {
    if (this.phase === "still" || this.phase === "sweep") {
      const still = this.phase === "still";
      return {
        active: this.active,
        phase: this.phase,
        title: still ? "Hold still" : "Your comfortable area",
        instruction: still
          ? "Rest your hand where it's comfortable, open and relaxed, and keep it there."
          : "Slowly move your hand around the area you can reach without stretching.",
        progress: Math.max(0, Math.min(1, progress)),
        error: this.error,
        handPresent,
        settling,
      };
    }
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
      title: this.phase === "intro" ? "Your open hand" : g.label,
      instruction,
      progress: Math.max(0, Math.min(1, progress)),
      error: this.error,
      handPresent,
      settling,
    };
  }
}
