/** MediaPipe-shaped data, kept out of types.ts so the HandInput contract the scene imports
 *  stays free of landmarks. No MediaPipe import here: pure types. */
export interface Landmark {
  x: number;
  y: number;
  z: number;
}

export interface HandTracker {
  /** Returns 21 landmarks, or null if detection ran and found no hand, or if the video
   *  has been stalled too long (see STALE_FRAME_TIMEOUT_MS) to keep trusting the cache. */
  detect(video: HTMLVideoElement, nowMs: number): Landmark[] | null;
  /** Handedness of the most recent detection, or null if no hand. Diagnostics only —
   *  deliberately NOT part of HandInput. */
  readonly handedness: string | null;
  /** True when the most recent detect() ran detection on a new webcam frame, false when it
   *  returned the cached result. Recording and measurement use only fresh frames. */
  readonly fresh: boolean;
  /** MediaPipe's metric 3D world landmarks for the most recent detection, or null. Recorded
   *  only; nothing consumes them yet. Optional so other trackers need not provide them. */
  readonly world?: Landmark[] | null;
}
