/**
 * Percentile of an ASCENDING-sorted array, by nearest rank on the index.
 *
 * Lifted verbatim out of ui/diagnostics.ts so calibration and diagnostics cannot
 * drift apart — the calibration thresholds are compared against distributions the
 * diagnostics tool printed, so the two must compute percentiles identically.
 * Sibling of median.ts, extracted for the same reason.
 */
export function percentile(sortedAsc: number[], p: number): number {
  if (sortedAsc.length === 0) return NaN;
  const idx = Math.min(
    sortedAsc.length - 1,
    Math.max(0, Math.round((p / 100) * (sortedAsc.length - 1))),
  );
  return sortedAsc[idx];
}
