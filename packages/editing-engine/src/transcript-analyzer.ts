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
    if (sourceMs >= seg.sourceStartMs && sourceMs < seg.sourceEndMs) {
      return seg.outputStartMs + (sourceMs - seg.sourceStartMs);
    }
  }
  const last = timelineMap.at(-1);
  return last && sourceMs === last.sourceEndMs ? last.outputEndMs : null;
}

export function mapSourceRangeToCurrentTimeline(
  sourceStartMs: number,
  sourceEndMs: number,
  timelineMap: readonly TimelineSegment[] | undefined,
  currentDurationMs: number,
  minDurationMs = 50,
): { startMs: number; endMs: number } | null {
  if (!timelineMap || timelineMap.length === 0) {
    const s = Math.max(0, sourceStartMs);
    const e = Math.min(currentDurationMs, sourceEndMs);
    return e - s >= minDurationMs ? { startMs: s, endMs: e } : null;
  }

  for (const seg of timelineMap) {
    const overlapStart = Math.max(sourceStartMs, seg.sourceStartMs);
    const overlapEnd = Math.min(sourceEndMs, seg.sourceEndMs);
    if (overlapEnd - overlapStart >= minDurationMs) {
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
  "erm",
  "err",
  "ah",
  "ahh",
  "eh",
  "mm",
  "mmm",
  "mhm",
  "hm",
  "hmm",
  "hmmm",
  "अं",
  "उम",
  "उह",
  "हम्",
]);

const HINGLISH_DISCOURSE_FILLERS = new Set([
  "matlab",
  "मतलब",
  "basically",
  "actually",
  "literally",
  "honestly",
  "sooo",
]);

const TWO_WORD_FILLER_PHRASES = new Set([
  "you know",
  "i mean",
  "sort of",
  "kind of",
]);

function isVocalHesitation(token: string): boolean {
  return SINGLE_FILLER_WORDS.has(token) ||
    /^(?:u+(?:h+m*|m+)|e+r+m*|a+h+|h+m+|m{2,}|अ+ं+|उ+ह+)$/.test(token);
}

function normalizeToken(word: string): string {
  return word
    .toLowerCase()
    .replace(/^[\s.,!?;:'"()[\]।…-]+|[\s.,!?;:'"()[\]।…-]+$/g, "")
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

  for (const [segmentIndex, seg] of transcript.segments.entries()) {
    const words = seg.words ?? [];
    for (let i = 0; i < words.length; i++) {
      const w = words[i]!;
      const norm = normalizeToken(w.word);
      if (!norm) continue;

      const durMs = w.endMs - w.startMs;
      const vocal = isVocalHesitation(norm);
      const sustained = vocal && durMs > 2500;
      if (durMs < 50 || (!vocal && durMs > 2500)) continue;

      const prevNorm = i > 0 ? normalizeToken(words[i - 1]!.word) : "";
      const nextNorm = i + 1 < words.length ? normalizeToken(words[i + 1]!.word) : "";
      const prevEnd =
        i > 0
          ? words[i - 1]!.endMs
          : transcript.segments[segmentIndex - 1]?.words?.at(-1)?.endMs;
      const nextStart =
        i + 1 < words.length
          ? words[i + 1]!.startMs
          : transcript.segments[segmentIndex + 1]?.words?.[0]?.startMs;
      const prevGap = prevEnd !== undefined ? w.startMs - prevEnd : 300;
      const nextGap = nextStart !== undefined ? nextStart - w.endMs : 300;

      let reason: string | null = null;
      let confidence: "high" | "medium" = "high";

      if (vocal) {
        reason = `Spoken filler ("${norm}")`;
        // Whisper's token confidence is evidence, not a guarantee that this is a filler.
        confidence = sustained || (w.probability !== undefined && w.probability < 0.75) ? "medium" : "high";
      } else if (
        nextNorm &&
        TWO_WORD_FILLER_PHRASES.has(`${norm} ${nextNorm}`) &&
        words[i + 1]!.endMs - w.startMs <= 1300
      ) {
        const w2 = words[i + 1]!;
        const afterStart =
          i + 2 < words.length
            ? words[i + 2]!.startMs
            : transcript.segments[segmentIndex + 1]?.words?.[0]?.startMs;
        const afterGap = afterStart !== undefined ? afterStart - w2.endMs : 300;
        const safeStart = prevGap < 45 ? w.startMs + 20 : Math.max(0, w.startMs - 10);
        const safeEnd = afterGap < 45 ? w2.endMs - 20 : w2.endMs + 10;
        if (safeEnd - safeStart >= 80) {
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
              reason: `Filler phrase ("${norm} ${nextNorm}")`,
              textSnippet: `${w.word} ${w2.word}`,
              confidence: "medium",
            });
          }
        }
        i += 1;
        continue;
      } else if (
        norm === "like" &&
        prevGap >= 110 &&
        nextGap >= 110 &&
        durMs >= 140 &&
        durMs <= 700
      ) {
        reason = 'Hesitation filler ("like")';
        confidence = "medium";
      } else if (prevNorm && prevNorm === norm && durMs <= 900) {
        reason = `Repeated word ("${norm} ${norm}")`;
        confidence = "medium";
      } else if (HINGLISH_DISCOURSE_FILLERS.has(norm) && durMs >= 180) {
        reason = `Possible discourse filler ("${norm}"); may carry meaning`;
        confidence = "medium";
      }

      if (reason) {
        // Shrink inward when touching adjacent speech; keep exact boundaries when isolated
        const safeStart = prevGap < 45 ? w.startMs + 20 : w.startMs;
        const safeEnd = nextGap < 45 ? w.endMs - 20 : w.endMs;
        if (safeEnd - safeStart < 55) continue;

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

  // Merge only overlapping cuts: even a short gap can contain meaningful speech.
  const sorted = rawCuts.sort((a, b) => a.startMs - b.startMs);
  const merged: CutCandidate[] = [];
  for (const cut of sorted) {
    const last = merged[merged.length - 1];
    if (last && cut.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, cut.endMs);
      if (cut.confidence === "medium") last.confidence = "medium";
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

  // Keep gaps intact: unmatched transcript segments may contain wanted speech.
  const merged: CutCandidate[] = [];
  for (const c of candidates.sort((a, b) => a.startMs - b.startMs)) {
    const last = merged[merged.length - 1];
    if (last && c.startMs <= last.endMs) {
      last.endMs = Math.max(last.endMs, c.endMs);
      last.textSnippet = [last.textSnippet, c.textSnippet].filter(Boolean).join(" ");
    } else {
      merged.push({ ...c });
    }
  }

  return merged;
}
