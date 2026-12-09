import type { TimeRangeMs } from "./editor.js";

/** Resolve low-volume intervals to explicit, independently reviewable cuts. */
export function resolvePauseCandidates(
  intervals: readonly TimeRangeMs[],
  speech: readonly TimeRangeMs[],
  existingCuts: readonly TimeRangeMs[],
  paddingMs: number,
): TimeRangeMs[] {
  const protectedRanges = [
    ...speech.map(({ startMs, endMs }) => ({
      startMs: Math.max(0, startMs - paddingMs),
      endMs: endMs + paddingMs,
    })),
    ...existingCuts,
  ];
  return intervals.flatMap(({ startMs, endMs }) => {
    let ranges = [{ startMs: startMs + paddingMs, endMs: endMs - paddingMs }];
    for (const guard of protectedRanges) {
      ranges = ranges.flatMap((range) => {
        if (guard.endMs <= range.startMs || guard.startMs >= range.endMs) return [range];
        return [
          { startMs: range.startMs, endMs: Math.min(range.endMs, guard.startMs) },
          { startMs: Math.max(range.startMs, guard.endMs), endMs: range.endMs },
        ];
      });
    }
    return ranges.filter((range) => range.endMs - range.startMs >= 150);
  });
}
