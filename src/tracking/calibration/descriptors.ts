import type { Landmark } from "../landmarks";
import type { HandInput } from "../types";
import type { GestureId } from "../thresholds";
import { pinchRatio, fistRatio } from "../gestures";

/**
 * One calibratable gesture.
 *
 * SCOPE, deliberately narrow: this describes a THRESHOLD gesture — a single scalar
 * where a low value means engaged, measured across two poses. Orbit and zoom from the
 * backlog are plausibly continuous and will not fit here. That is accepted, not an
 * oversight: no accommodation for undesigned gesture shapes is built into this type,
 * the derivation formula, or the flow. Gesture four either fits this list as one entry,
 * or it gets its own mechanism — and the second outcome is normal.
 */
export interface CalibratableGesture {
  id: GestureId;
  label: string;
  /** Low means engaged. */
  ratio: (lm: Landmark[]) => number;
  /** Bump when the ratio math changes; stored entries below this are discarded. */
  ratioVersion: number;
  hasHardRelease: boolean;
  holdInstruction: string;
  tryItInstruction: string;
  /** Shown when the closed and open poses failed to separate. */
  separationHint: string;
  /** Reads the gesture's engaged state off the app's real composed input. */
  fired: (input: HandInput) => boolean;
}

/**
 * ORDER MATTERS. Pinch is calibrated first. Fist-first would be marginally more robust
 * — during the pinch try-it the fist detector is still on defaults, and a hand that
 * falsely reads as a fist blocks the pinch — but a pinching hand measures ~2.61 on the
 * fist ratio against FIST_OFF 1.8, and teaching erase before draw is poor onboarding.
 * The session guards the case explicitly. If it bites in practice, swap these two.
 */
export const GESTURES: CalibratableGesture[] = [
  {
    id: "pinch",
    label: "Your pinch",
    ratio: pinchRatio,
    ratioVersion: 1,
    hasHardRelease: true,
    holdInstruction: "Touch your thumb and index finger together, and hold.",
    tryItInstruction: "Now open your hand, then pinch once to try it.",
    separationHint:
      "That read about the same as your open hand — make sure your thumb and index finger actually touch.",
    fired: (input) => input.pinching,
  },
  {
    id: "fist",
    label: "Your fist",
    ratio: fistRatio,
    ratioVersion: 1,
    hasHardRelease: false,
    holdInstruction: "Close your hand into a fist, and hold.",
    tryItInstruction: "Now open your hand, then make a fist once to try it.",
    separationHint:
      "That read about the same as your open hand — curl all four fingers right in.",
    fired: (input) => input.erasing,
  },
];
