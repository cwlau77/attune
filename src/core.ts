/**
 * The publishable core (PRD v2 scope item 7): per-user calibration, adaptation, record and
 * replay, and the benchmark. Everything a webcam hand-input app would take from Attune.
 *
 * BOUNDARY RULE: nothing reachable from this file may import `ui/`, `scene/`, `three` or
 * `@mediapipe/*`. The input is plain landmarks (`Landmark[]`) from any tracker, so a host
 * app keeps its own MediaPipe setup. The check command is in CLAUDE.md §5 ("Publishable
 * core"); run it after any change. Publishing is an open decision (PRD v2 §9.3), not done.
 */
export type { Landmark, HandTracker } from "./tracking/landmarks";
export type { HandInput, Vec3 } from "./tracking/types";
export { HandInputSource } from "./tracking/handInput";
export { pinchRatio, fistRatio } from "./tracking/gestures";
export type { GestureId, GestureThresholds } from "./tracking/thresholds";
export { getThresholds, setThresholds, resetThresholds, defaultThresholds } from "./tracking/thresholds";
export { getMinCutoff, setMinCutoff, resetMinCutoff } from "./tracking/smoothingStore";

export { CalibrationSession } from "./tracking/calibration/session";
export type { CalibrationState } from "./tracking/calibration/session";
export { GESTURES } from "./tracking/calibration/descriptors";
export { summarize, derive, validate, verifyFixture } from "./tracking/calibration/derive";
export { loadProfile, applyProfile } from "./tracking/calibration/storage";
export { loadMotion, verifyMotion } from "./tracking/calibration/motion";
export type { MotionProfile } from "./tracking/calibration/motion";

export { deriveProfile, currentProfile, DEFAULT_PROFILE, verifyAdapt } from "./adapt/derive";
export type { AdaptProfile } from "./adapt/derive";
export { throughput, verifyFitts } from "./adapt/fitts";

export { Recorder, ReplayTracker, replayOffline, applyJitter, verifyReplay, verifyJitter } from "./tracking/replay";
export type { Recording } from "./tracking/replay";
export { runBenchmark, verifyBenchmark, TASK_SCRIPT } from "./tracking/benchmark";
