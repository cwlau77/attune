import type { GestureId, GestureThresholds } from "../thresholds";
import { setThresholds, resetThresholds } from "../thresholds";
import type { Distribution } from "./derive";
import { GESTURES } from "./descriptors";

// Legacy key from the Air-Draw era, kept on purpose: renaming it would orphan every
// saved calibration profile and silently re-launch the wizard. See CLAUDE.md section 5 (Attune pivot).
export const KEY = "air-draw.calibration";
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

/**
 * True when the storage key EXISTS, whatever its contents.
 *
 * Deliberately NOT `loadProfile() !== null`. Spec §4.6 auto-launches on exactly ONE
 * condition — the key is absent — so a corrupt or stale entry must fall back to defaults
 * with no wizard. Gating auto-launch on `loadProfile()` traps a user whose stored profile
 * trips the range check in a flow they meet on every single load.
 *
 * Returns false when reading throws, because a throw says nothing about the key. The
 * auto-launch gate therefore checks `isStorageReadable()` as well: with storage blocked,
 * `markSkipped()`'s write is swallowed too, so the wizard would return on every load with
 * no way to suppress it.
 */
export function hasStoredProfile(): boolean {
  try {
    return localStorage.getItem(KEY) !== null;
  } catch {
    return false;
  }
}

/** False when localStorage cannot even be read — private browsing, storage disabled.
 *  Per spec §6 the session then runs in memory and says nothing about it. */
export function isStorageReadable(): boolean {
  try {
    localStorage.getItem(KEY);
    return true;
  } catch {
    return false;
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
/**
 * The same set `applyProfile()` reports, WITHOUT touching the runtime store.
 *
 * Used to refresh the Calibrate button's offer marker after a session ends. Re-running
 * `applyProfile()` there would be wrong: with storage unavailable the just-derived
 * thresholds are live in memory and unpersistable (§6), and re-applying would reset them
 * to defaults — silently undoing the calibration the user just completed.
 */
export function uncalibratedGestures(): GestureId[] {
  const profile = loadProfile();
  return GESTURES.filter((g) => !profile?.gestures[g.id]).map((g) => g.id);
}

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
