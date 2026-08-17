import type { GestureId, GestureThresholds } from "../thresholds";
import { setThresholds, resetThresholds } from "../thresholds";
import type { Distribution } from "./derive";
import { GESTURES } from "./descriptors";

const KEY = "air-draw.calibration";
const SCHEMA = 1;

export interface StoredGesture {
  ratioVersion: number;
  thresholds: GestureThresholds;
  /** Kept so a REVISED formula can re-derive from data already on disk instead of
   *  asking every user to re-capture. The margins are explicitly unsettled, so this
   *  is the expected first use, not a hypothetical one. */
  summary: Distribution;
}

export interface StoredProfile {
  schema: number;
  capturedAt: string;
  /** Set when the user dismissed the flow at the intro without capturing anything.
   *  Its only job is to stop the flow auto-launching on every load. */
  skipped?: boolean;
  gestures: Partial<Record<GestureId, StoredGesture>>;
}

function thresholdsOk(t: unknown): t is GestureThresholds {
  if (typeof t !== "object" || t === null) return false;
  const c = t as GestureThresholds;
  if (!Number.isFinite(c.on) || !Number.isFinite(c.off)) return false;
  if (!(c.off > c.on) || c.on <= 0) return false;
  if (c.hard !== undefined && (!Number.isFinite(c.hard) || !(c.hard > c.off))) return false;
  return true;
}

/**
 * Returns the stored profile, or null if there is none or it is unusable.
 *
 * The range check matters more than it looks: a corrupted profile that quietly
 * disables the pinch is exactly the "worse than no calibration" failure this feature
 * exists to prevent, so anything malformed is discarded wholesale rather than
 * partially trusted.
 */
export function loadProfile(): StoredProfile | null {
  let raw: string | null;
  try {
    raw = localStorage.getItem(KEY);
  } catch {
    return null; // storage disabled; run on defaults, in memory
  }
  if (raw === null) return null;

  try {
    const parsed = JSON.parse(raw) as StoredProfile;
    if (parsed.schema !== SCHEMA || typeof parsed.gestures !== "object") return null;
    for (const [id, entry] of Object.entries(parsed.gestures)) {
      if (!entry || !thresholdsOk(entry.thresholds)) return null;
      const descriptor = GESTURES.find((g) => g.id === (id as GestureId));
      if (!descriptor) continue; // an id we no longer know about; harmless
      if (entry.ratioVersion !== descriptor.ratioVersion) {
        delete parsed.gestures[id as GestureId]; // stale math, discard just this one
      }
    }
    return parsed;
  } catch {
    return null;
  }
}

function write(profile: StoredProfile): void {
  try {
    localStorage.setItem(KEY, JSON.stringify(profile));
  } catch {
    // Private browsing or a full quota. The thresholds still apply for this session;
    // telling the user mid-onboarding that settings will not persist helps nobody.
  }
}

/** Persists one completed gesture, keeping any others already stored. Called as each
 *  gesture finishes, so abandoning the flow halfway keeps what already succeeded. */
export function saveGesture(id: GestureId, entry: StoredGesture): void {
  const existing = loadProfile();
  write({
    schema: SCHEMA,
    capturedAt: new Date().toISOString(),
    gestures: { ...(existing?.gestures ?? {}), [id]: entry },
  });
}

export function markSkipped(): void {
  if (loadProfile() !== null) return; // already have something; do not overwrite it
  write({ schema: SCHEMA, capturedAt: new Date().toISOString(), skipped: true, gestures: {} });
}

/**
 * Applies every stored gesture to the runtime store and returns the ids that were left
 * on defaults — because nothing was stored for them, or their ratioVersion was stale.
 *
 * That return value is the answer to the concern this whole design exists for: adding
 * gesture four later means every existing user has no entry for it, and it reports
 * itself instead of silently running someone else's thresholds.
 */
export function applyProfile(): GestureId[] {
  const profile = loadProfile();
  const uncalibrated: GestureId[] = [];
  for (const g of GESTURES) {
    const entry = profile?.gestures[g.id];
    if (entry) setThresholds(g.id, entry.thresholds);
    else {
      resetThresholds(g.id);
      uncalibrated.push(g.id);
    }
  }
  return uncalibrated;
}
