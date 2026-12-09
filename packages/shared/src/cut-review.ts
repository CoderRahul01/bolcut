import type { CommandPlanResult, EditOperation } from "./editing.js";

export const SHORT_SECTION_WARNING_PREFIX = "Short retained sections:";

/** Flag tiny retained islands; never silently discard material to remove them. */
export function shortKeptSegments(operations: readonly EditOperation[], durationMs: number, limitMs = 300): number {
  const cuts = operations.filter((op): op is Extract<EditOperation, { type: "cut_segment" }> => op.type === "cut_segment").map(({ startMs, endMs }) => ({ startMs: Math.max(0, startMs), endMs: Math.min(durationMs, endMs) })).filter((cut) => cut.endMs > cut.startMs).sort((a, b) => a.startMs - b.startMs);
  if (!cuts.length) return 0;
  let cursor = 0;
  let count = 0;
  for (const cut of cuts) {
    const remaining = cut.startMs - cursor;
    if (remaining > 0 && remaining < limitMs) count++;
    cursor = Math.max(cursor, cut.endMs);
  }
  if (durationMs - cursor > 0 && durationMs - cursor < limitMs) count++;
  return count;
}

export function shortKeptSegmentsWarning(operations: readonly EditOperation[], durationMs: number): string | null {
  const count = shortKeptSegments(operations, durationMs);
  return count ? `${SHORT_SECTION_WARNING_PREFIX} ${count} ${count === 1 ? "section is" : "sections are"} shorter than 0.3 seconds and may feel abrupt. Listen to the nearby cuts before applying.` : null;
}

export const SPEECH_CLEANUP_COMMAND = "Remove unnecessary pauses and filler words.";

export function selectedReviewOperations(plan: CommandPlanResult, overrides: Record<string, boolean> = {}) {
  const selected = new Map((plan.proposedCuts ?? []).map((cut) => {
    const key = `${cut.startMs}-${cut.endMs}`;
    return [key, overrides[key] ?? cut.confidence === "high"];
  }));
  return plan.operations.filter((op) =>
    op.type !== "cut_segment" || selected.get(`${op.startMs}-${op.endMs}`) !== false
  );
}
