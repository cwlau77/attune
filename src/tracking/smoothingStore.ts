import { ONE_EURO_MIN_CUTOFF } from "../config";

/** Runtime One Euro minCutoff, read by every filter built without an explicit value. Only
 *  the Control surface's adaptive toggle changes it; Sketch mode always runs the default. */
let minCutoff = ONE_EURO_MIN_CUTOFF;

export function getMinCutoff(): number {
  return minCutoff;
}

export function setMinCutoff(hz: number): void {
  minCutoff = hz;
}

export function resetMinCutoff(): void {
  minCutoff = ONE_EURO_MIN_CUTOFF;
}
