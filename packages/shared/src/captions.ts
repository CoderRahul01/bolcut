import type { TimelineSegment, VideoTranscript } from "./editing.js";

export interface CaptionCorrection { segmentIndex: number; wordIndex: number; sourceStartMs: number; sourceEndMs: number; originalText: string; text: string }
export interface CaptionWord { text: string; start: number; end: number; part: number; segmentIndex: number; wordIndex: number; sourceStartMs: number; sourceEndMs: number; originalText: string }
export interface CaptionCue { start: number; end: number; words: CaptionWord[]; part: number }

/** Produce editable captions on the active revision timeline from word timestamps. */
export function buildRevisionCaptionCues(transcript: VideoTranscript, timeline: readonly TimelineSegment[], corrections: readonly CaptionCorrection[] = []): CaptionCue[] {
  const words: CaptionWord[] = [];
  const fixes = new Map(corrections.map((fix) => [`${fix.segmentIndex}:${fix.wordIndex}`, fix]));
  for (const [segmentIndex, segment] of transcript.segments.entries()) {
    for (const [wordIndex, word] of (segment.words ?? []).entries()) {
      const fix = fixes.get(`${segmentIndex}:${wordIndex}`);
      const corrected = fix && fix.originalText === word.word && fix.sourceStartMs === word.startMs && fix.sourceEndMs === word.endMs ? fix.text : word.word;
      const text = corrected.replace(/[\r\n]+/g, " ").trim();
      if (!text || word.endMs <= word.startMs) continue;
      // Assign a partially cut word only to the retained section containing its midpoint.
      const midpoint = (word.startMs + word.endMs) / 2;
      const part = timeline.findIndex((range) => midpoint >= range.sourceStartMs && midpoint < range.sourceEndMs);
      if (part < 0) continue;
      const range = timeline[part]!;
      const start = range.outputStartMs + Math.max(word.startMs, range.sourceStartMs) - range.sourceStartMs;
      const end = range.outputStartMs + Math.min(word.endMs, range.sourceEndMs) - range.sourceStartMs;
      if (end > start) words.push({ text, start, end, part, segmentIndex, wordIndex, sourceStartMs: word.startMs, sourceEndMs: word.endMs, originalText: word.word });
    }
  }
  words.sort((a, b) => a.start - b.start || a.end - b.end);
  const cues: CaptionCue[] = [];
  for (const word of words) {
    const last = cues.at(-1);
    if (last && last.part === word.part && last.words.length < 6 && word.end - last.start <= 3500 && word.start - last.end <= 700) {
      last.words.push(word);
      last.end = Math.max(last.end, word.end);
    } else {
      // Avoid overlapping subtitle cues when model timestamps overlap.
      const start = last ? Math.max(last.end, word.start) : word.start;
      if (word.end > start) cues.push({ start, end: word.end, words: [word], part: word.part });
    }
  }
  return cues;
}

export function buildRevisionSrt(transcript: VideoTranscript, timeline: readonly TimelineSegment[], corrections: readonly CaptionCorrection[] = []): string {
  const cues = buildRevisionCaptionCues(transcript, timeline, corrections);
  const time = (ms: number) => {
    const n = Math.max(0, Math.round(ms));
    const h = Math.floor(n / 3600000), m = Math.floor(n / 60000) % 60, s = Math.floor(n / 1000) % 60;
    return `${String(h).padStart(2, "0")}:${String(m).padStart(2, "0")}:${String(s).padStart(2, "0")},${String(n % 1000).padStart(3, "0")}`;
  };
  return cues.map((cue, i) => `${i + 1}\n${time(cue.start)} --> ${time(cue.end)}\n${cue.words.map((word) => word.text).join(" ")}\n`).join("\n");
}
