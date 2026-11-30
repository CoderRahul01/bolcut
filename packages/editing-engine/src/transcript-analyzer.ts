import type {
  CutCandidate,
  TimelineSegment,
  VideoMetadata,
  VideoTranscript,
} from "@bolcut/shared";
import { getBinaryCommand } from "./binaries.js";
import { spawnProcess } from "./runner.js";
import { durationSecToMs } from "./timeline.js";

/**
 * Extracts mono 16kHz PCM WAV audio from a video file for Faster Whisper transcription.
 */
export async function extractAudioForTranscription(
  videoPath: string,
  outputWavPath: string,
): Promise<void> {
  const ffmpegCmd = getBinaryCommand("ffmpeg");
  await spawnProcess(
    ffmpegCmd,
    [
      "-y",
      "-i",
      videoPath,
      "-vn",
      "-ac",
      "1",
      "-ar",
      "16000",
      "-c:a",
      "pcm_s16le",
      outputWavPath,
    ],
    { timeoutMs: 120_000 },
  );
}

/**
 * Maps an original source timestamp (ms) into the current revision's timeline (ms).
 * Returns null if that source moment was already cut in a previous revision.
 */
export function mapSourceMsToOutputMs(
  timelineMap: readonly TimelineSegment[],
  sourceMs: number,
): number | null {
  for (const seg of timelineMap) {
    if (sourceMs >= seg.sourceStartMs && sourceMs <= seg.sourceEndMs) {
      return seg.outputStartMs + (sourceMs - seg.sourceStartMs);
    }
  }
  return null;
}

function mapSourceRangeToCurrentTimeline(
  sourceStartMs: number,
  sourceEndMs: number,
  timelineMap: readonly TimelineSegment[] | undefined,
  currentDurationMs: number,
): { startMs: number; endMs: number } | null {
  if (!timelineMap || timelineMap.length === 0) {
    const s = Math.max(0, sourceStartMs);
    const e = Math.min(currentDurationMs, sourceEndMs);
    return e - s >= 80 ? { startMs: s, endMs: e } : null;
  }

  for (const seg of timelineMap) {
    const overlapStart = Math.max(sourceStartMs, seg.sourceStartMs);
    const overlapEnd = Math.min(sourceEndMs, seg.sourceEndMs);
    if (overlapEnd - overlapStart >= 80) {
      return {
        startMs: seg.outputStartMs + (overlapStart - seg.sourceStartMs),
        endMs: seg.outputStartMs + (overlapEnd - seg.sourceStartMs),
      };
    }
  }
  return null;
}

const SINGLE_FILLER_WORDS = new Set([
  "um",
  "umm",
  "ummm",
  "uh",
  "uhh",
  "uhhh",
  "er",
  "err",
  "ah",
  "ahh",
  "hm",
  "hmm",
  "hmmm",
  "matlab",
  "umm...",
  "uh...",
  "अं",
  "उम",
  "हम्",
]);

const HINGLISH_DISCOURSE_FILLERS = new Set([
  "basically",
  "actually",
  "literally",
  "sooo",
]);

function normalizeToken(word: string): string {
  return word
    .toLowerCase()
    .replace(/^[\s.,!?;:'"()[\]।-]+|[\s.,!?;:'"()[\]।-]+$/g, "")
    .trim();
}

/**
 * Identifies reliable filler-word cut candidates from word-level transcript timestamps.
 * Avoids clipping adjacent meaningful words by enforcing duration bounds and safety margins.
 */
export function findFillerWordCuts(
  transcript: VideoTranscript,
  metadata: VideoMetadata,
  timelineMap?: readonly TimelineSegment[],
): CutCandidate[] {
  const currentDurationMs = durationSecToMs(metadata.durationSec);
  const rawCuts: CutCandidate[] = [];

  for (const seg of transcript.segments) {
    const words = seg.words ?? [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      const norm = normalizeToken(w.word);
      if (!norm) continue;

      const durMs = w.endMs - w.startMs;
      if (durMs < 100 || durMs > 2200) continue;

      const prevNorm = i > 0 ? normalizeToken(words[i - 1]!.word) : "";
      const nextNorm = i + 1 < words.length ? normalizeToken(words[i + 1]!.word) : "";

      let reason: string | null = null;
      let confidence: "high" | "medium" = "high";

      if (SINGLE_FILLER_WORDS.has(norm)) {
        reason = `Spoken filler ("${norm}")`;
        confidence = "high";
      } else if (
        norm === "you" &&
        nextNorm === "know" &&
        words[i + 1]!.endMs - w.startMs <= 1200
      ) {
        const mapped = mapSourceRangeToCurrentTimeline(
          w.startMs,
          words[i + 1]!.endMs,
          timelineMap,
          currentDurationMs,
        );
        if (mapped) {
          rawCuts.push({
            startMs: mapped.startMs,
            endMs: mapped.endMs,
            reason: 'Filler phrase ("you know")',
            textSnippet: `${w.word} ${words[i + 1]!.word}`,
            confidence: "medium",
          });
        }
        i += 1;
        continue;
      } else if (prevNorm && prevNorm === norm && durMs <= 900) {
        reason = `Repeated word ("${norm} ${norm}")`;
        confidence = "medium";
      } else if (HINGLISH_DISCOURSE_FILLERS.has(norm) && durMs >= 220) {
        reason = `Filler word ("${norm}")`;
        confidence = "medium";
      }

      if (reason) {
        const prevEnd = i > 0 ? words[i - 1]!.endMs : w.startMs;
        const nextStart = i + 1 < words.length ? words[i + 1]!.startMs : w.endMs;
        // Shrink cut window slightly inward when adjacent words are tight so we don't clip speech
        const safeStart = w.startMs - prevEnd < 50 ? w.startMs + 25 : w.startMs;
        const safeEnd = nextStart - w.endMs < 50 ? w.endMs - 25 : w.endMs;
        if (safeEnd - safeStart < 90) continue;

        const mapped = mapSourceRangeToCurrentTimeline(
          safeStart,
          safeEnd,
          timelineMap,
          currentDurationMs,
        );
        if (mapped) {
          rawCuts.push({
            startMs: mapped.startMs,
            endMs: mapped.endMs,
            reason,
            textSnippet: w.word,
            confidence,
          });
        }
      }
    }
  }

  // Merge cuts within 120ms and ensure cuts never eat the entire video
  const sorted = rawCuts.sort((a, b) => a.startMs - b.startMs);
  const merged: CutCandidate[] = [];
  for (const cut of sorted) {
    const last = merged[merged.length - 1];
    if (last && cut.startMs - last.endMs <= 120) {
      last.endMs = Math.max(last.endMs, cut.endMs);
      last.textSnippet = [last.textSnippet, cut.textSnippet]
        .filter(Boolean)
        .join(" ");
    } else {
      merged.push({ ...cut });
    }
  }

  return merged;
}

const INTRO_PHRASE_PATTERNS = [
  /\b(hi|hello|hey)\s+(everyone|guys|folks|friends|all)\b/i,
  /\b(my name is|i'm|welcome to|welcome back|in this video)\b/i,
  /\b(introduce myself|introduction)\b/i,
  /\b(namaste|hello dosto|mera naam|main hoon|aaj ki video|swagat hai)\b/i,
  /(नमस्ते|मेरा नाम|मैं हूँ|आज के वीडियो|स्वागत है)/,
];

const STOP_WORDS = new Set([
  "remove",
  "cut",
  "delete",
  "the",
  "part",
  "where",
  "when",
  "that",
  "this",
  "about",
  "from",
  "video",
  "clip",
  "hata",
  "hatao",
  "kaat",
  "karo",
  "jahan",
  "maine",
  "diya",
  "hai",
  "woh",
  "vo",
  "wala",
  "portion",
  "section",
  "segment",
  "please",
]);

/**
 * Finds candidate transcript segments matching an intro or topic-based cut instruction.
 */
export function findTopicCutCandidates(
  transcript: VideoTranscript,
  instructionText: string,
  metadata: VideoMetadata,
  timelineMap?: readonly TimelineSegment[],
): CutCandidate[] {
  const currentDurationMs = durationSecToMs(metadata.durationSec);
  const lower = instructionText.toLowerCase();
  const isIntroRequest =
    /\b(introduce|introduction|intro|greeting|mera\s+naam)\b/i.test(lower) ||
    lower.includes("इंट्रो");

  const queryKeywords = lower
    .replace(/[^a-z0-9\u0900-\u097f\s]/gi, " ")
    .split(/\s+/)
    .map((w) => w.trim())
    .filter((w) => w.length >= 3 && !STOP_WORDS.has(w));

  const candidates: CutCandidate[] = [];

  for (let i = 0; i < transcript.segments.length; i++) {
    const seg = transcript.segments[i]!;
    const segStartMs = Math.round(seg.start * 1000);
    const segEndMs = Math.round(seg.end * 1000);
    const segTextLower = seg.text.toLowerCase();

    let matched = false;
    let reason = "";
    let confidence: "high" | "medium" = "medium";

    if (isIntroRequest) {
      // Intro usually occurs in the opening 35% (or first 45s) of a video
      const earlyWindow = segStartMs <= Math.max(45_000, currentDurationMs * 0.35);
      const matchesIntroPhrase = INTRO_PHRASE_PATTERNS.some((re) =>
        re.test(seg.text),
      );
      if (earlyWindow && matchesIntroPhrase) {
        matched = true;
        reason = "Detected self-introduction segment";
        confidence = "high";
      } else if (i === 0 && segEndMs - segStartMs <= 20_000 && segEndMs <= 25_000) {
        matched = true;
        reason = "Opening segment (possible introduction)";
        confidence = "medium";
      }
    }

    if (!matched && queryKeywords.length > 0) {
      const hits = queryKeywords.filter((kw) => segTextLower.includes(kw));
      if (hits.length > 0) {
        matched = true;
        reason = `Matches spoken topic (${hits.slice(0, 3).join(", ")})`;
        confidence = hits.length >= 2 ? "high" : "medium";
      }
    }

    if (matched) {
      const mapped = mapSourceRangeToCurrentTimeline(
        segStartMs,
        segEndMs,
        timelineMap,
        currentDurationMs,
      );
      if (mapped && mapped.endMs - mapped.startMs < currentDurationMs - 300) {
        candidates.push({
          startMs: mapped.startMs,
          endMs: mapped.endMs,
          reason,
          textSnippet: seg.text,
          confidence,
        });
      }
    }
  }

  // Merge adjacent matched segments (e.g. two back-to-back intro sentences)
  const merged: CutCandidate[] = [];
  for (const c of candidates.sort((a, b) => a.startMs - b.startMs)) {
    const last = merged[merged.length - 1];
    if (last && c.startMs - last.endMs <= 800) {
      last.endMs = Math.max(last.endMs, c.endMs);
      last.textSnippet = [last.textSnippet, c.textSnippet].filter(Boolean).join(" ");
    } else {
      merged.push({ ...c });
    }
  }

  return merged;
}
