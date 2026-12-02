import { FilesetResolver, HandLandmarker } from "@mediapipe/tasks-vision";
import { WASM_PATH, MODEL_PATH, DELEGATE, STALE_FRAME_TIMEOUT_MS } from "../config";

/** Vite's base URL ("/" by default), so a build served under a subpath still finds the assets.
 *  Kept out of config.ts: the core must not depend on Vite. */
const BASE = import.meta.env.BASE_URL;
import { ERROR_MESSAGES } from "../ui/errorDisplay";
import type { HandTracker, Landmark } from "./landmarks";

// Kept importable from here for existing callers; the types live in landmarks.ts so code that
// never touches MediaPipe never has to reference this file.
export type { HandTracker, Landmark };

/** Thrown with a user-facing message already chosen. */
export class TrackerError extends Error {}

export async function createHandTracker(): Promise<HandTracker> {
  let landmarker: HandLandmarker;
  try {
    const vision = await FilesetResolver.forVisionTasks(BASE + WASM_PATH);
    landmarker = await HandLandmarker.createFromOptions(vision, {
      baseOptions: { modelAssetPath: BASE + MODEL_PATH, delegate: DELEGATE },
      runningMode: "VIDEO",
      numHands: 1,
    });
  } catch (err) {
    console.error("[attune] landmarker init failed", err);
    throw new TrackerError(ERROR_MESSAGES.modelFailed);
  }

  // detectForVideo throws if the timestamp does not strictly increase (PLAN.md §6),
  // so skip frames the video has not advanced past.
  let lastVideoTime = -1;
  let lastResult: Landmark[] | null = null;
  let lastHandedness: string | null = null;
  let lastWorld: Landmark[] | null = null;
  let lastAdvanceMs = -1;
  let fresh = false;

  return {
    detect(video, nowMs) {
      fresh = false;
      // A stale frame means "no new information", NOT "no hand". Returning null here
      // would make the consumer see the hand vanish on every frame where rAF (~60fps)
      // has advanced but the webcam (~30fps) has not — which in later tasks ends the
      // active stroke and resets the smoothing filters. Return the previous result...
      if (video.currentTime === lastVideoTime) {
        // ...but only for a bounded time. If currentTime never advances again (webcam
        // unplugged, macOS handing the device to another app, track ended), the frame
        // is not "briefly stale", it is gone — keep returning cached landmarks forever
        // and the cursor freezes with an active stroke that never ends. Past the
        // timeout, fall through to the hand-loss path instead.
        if (lastAdvanceMs < 0 || nowMs - lastAdvanceMs <= STALE_FRAME_TIMEOUT_MS) {
          return lastResult;
        }
        lastResult = null;
        lastHandedness = null;
        lastWorld = null;
        return lastResult;
      }
      lastVideoTime = video.currentTime;
      lastAdvanceMs = nowMs;
      fresh = true;

      const result = landmarker.detectForVideo(video, nowMs);
      const hand = result.landmarks[0];
      lastResult = hand && hand.length > 0 ? hand : null;
      lastHandedness = lastResult ? (result.handedness[0]?.[0]?.categoryName ?? null) : null;
      lastWorld = lastResult ? (result.worldLandmarks[0] ?? null) : null;
      return lastResult;
    },
    get handedness() {
      return lastHandedness;
    },
    get fresh() {
      return fresh;
    },
    get world() {
      return lastWorld;
    },
  };
}
