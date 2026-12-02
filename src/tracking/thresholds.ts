import {
  PINCH_ON,
  PINCH_OFF,
  PINCH_RELEASE_HARD,
  FIST_ON,
  FIST_OFF,
} from "../config";

export type GestureId = "pinch" | "fist";

export interface GestureThresholds {
  /** Engage below this ratio. */
  on: number;
  /** Release above this ratio, subject to whatever debounce the detector applies. */
  off: number;
  /** Immediate-release escape, above which no debounce applies. Pinch only —
   *  FistDetector has no debounce to escape from. */
  hard?: number;
}

/**
 * The shipped values, from config.ts. These are ten rounds of measurement against one
 * pair of hands: correct for that user, and the reason calibration exists for everyone
 * else. They remain the fallback whenever a user has no stored profile.
 */
const defaults: Record<GestureId, GestureThresholds> = {
  pinch: { on: PINCH_ON, off: PINCH_OFF, hard: PINCH_RELEASE_HARD },
  fist: { on: FIST_ON, off: FIST_OFF },
};

const active: Record<GestureId, GestureThresholds> = {
  pinch: { ...defaults.pinch },
  fist: { ...defaults.fist },
};

/** Read by the detectors every frame. Returns the live object; do not mutate it. */
export function getThresholds(id: GestureId): GestureThresholds {
  return active[id];
}

export function setThresholds(id: GestureId, t: GestureThresholds): void {
  active[id] = { ...t };
}

export function resetThresholds(id: GestureId): void {
  active[id] = { ...defaults[id] };
}

/** A copy of every gesture's live thresholds. */
export function snapshotThresholds(): Record<GestureId, GestureThresholds> {
  return { pinch: { ...active.pinch }, fist: { ...active.fist } };
}

/** Replaces every gesture's live thresholds at once. */
export function applyThresholds(all: Record<GestureId, GestureThresholds>): void {
  setThresholds("pinch", all.pinch);
  setThresholds("fist", all.fist);
}

export function defaultThresholds(id: GestureId): GestureThresholds {
  return { ...defaults[id] };
}
