import {
  CommandPlanResultSchema,
  EditOperationSchema,
  type CommandPlanResult,
  type CutCandidate,
  type EditOperation,
  type PlannerMode,
  type PlannerProvider,
  type TimelineSegment,
  type VideoMetadata,
  type VideoTranscript,
} from "@bolcut/shared";
import { z } from "zod";
import {
  describeOperation,
  durationSecToMs,
  EditValidationError,
  validateOperationsSequence,
} from "./timeline.js";
import {
  findFillerWordCuts,
  findTopicCutCandidates,
  mapSourceRangeToCurrentTimeline,
} from "./transcript-analyzer.js";

export interface PlanContext {
  metadata?: VideoMetadata;
  timelineMap?: readonly TimelineSegment[];
  transcript?: VideoTranscript | null;
  previousCommands?: readonly string[];
  activeRevisionNumber?: number;
  estimatedSilenceSavingsSec?: number;
}

const NUMBER_WORDS: Record<string, number> = {
  zero: 0,
  one: 1,
  two: 2,
  three: 3,
  four: 4,
  five: 5,
  six: 6,
  seven: 7,
  eight: 8,
  nine: 9,
  ten: 10,
  eleven: 11,
  twelve: 12,
  thirteen: 13,
  fourteen: 14,
  fifteen: 15,
  sixteen: 16,
  seventeen: 17,
  eighteen: 18,
  nineteen: 19,
  twenty: 20,
  thirty: 30,
  forty: 40,
  fifty: 50,
  sixty: 60,
  half: 0.5,
  ek: 1,
  teen: 3,
  char: 4,
  chaar: 4,
  paanch: 5,
  panch: 5,
  chhe: 6,
  saat: 7,
  aath: 8,
  nau: 9,
  das: 10,
  gyarah: 11,
  barah: 12,
  pandrah: 15,
  bees: 20,
  tees: 30,
  chalis: 40,
  pachas: 50,
  saath: 60,
  aadha: 0.5,
  "एक": 1,
  "दो": 2,
  "तीन": 3,
  "चार": 4,
  "पांच": 5,
  "पाँच": 5,
  "छह": 6,
  "सात": 7,
  "आठ": 8,
  "नौ": 9,
  "दस": 10,
  "पंद्रह": 15,
  "बीस": 20,
  "तीस": 30,
  "साठ": 60,
};

export function getPlannerMode(): PlannerMode {
  if (
    process.env.PUBLIC_DEMO_MODE === "true" &&
    process.env.ALLOW_PUBLIC_LLM !== "true"
  ) {
    return {
      activeProvider: "deterministic",
      claudeConfigured: false,
      openrouterConfigured: false,
      cloudflareConfigured: false,
      ollamaConfigured: false,
    };
  }
  const claudeConfigured = Boolean(process.env.ANTHROPIC_API_KEY?.trim());
  const openrouterConfigured = Boolean(process.env.OPENROUTER_API_KEY?.trim());
  const cloudflareConfigured = Boolean(
    process.env.CF_WORKERS_AI_URL?.trim() && process.env.CF_EDGE_AI_SECRET?.trim(),
  );
  const ollamaConfigured = Boolean(process.env.OLLAMA_BASE_URL?.trim());
  const order = getProviderCascadeOrder({
    claudeConfigured,
    openrouterConfigured,
    cloudflareConfigured,
    ollamaConfigured,
  });
  return {
    activeProvider: order[0] ?? "deterministic",
    claudeConfigured,
    openrouterConfigured,
    cloudflareConfigured,
    ollamaConfigured,
  };
}

function getProviderCascadeOrder(flags: {
  claudeConfigured: boolean;
  openrouterConfigured: boolean;
  cloudflareConfigured: boolean;
  ollamaConfigured: boolean;
}): Array<"openrouter" | "claude" | "cloudflare" | "ollama"> {
  const priority = process.env.PLANNER_PRIORITY?.trim().toLowerCase();
  const baseOrder: Array<"openrouter" | "claude" | "cloudflare" | "ollama"> =
    priority === "claude"
      ? ["claude", "openrouter", "cloudflare", "ollama"]
      : priority === "cloudflare"
        ? ["cloudflare", "claude", "openrouter", "ollama"]
        : priority === "ollama"
          ? ["ollama", "cloudflare", "openrouter", "claude"]
          : ["openrouter", "claude", "cloudflare", "ollama"];

  return baseOrder.filter((provider) => {
    if (provider === "openrouter") return flags.openrouterConfigured;
    if (provider === "claude") return flags.claudeConfigured;
    if (provider === "cloudflare") return flags.cloudflareConfigured;
    return flags.ollamaConfigured;
  });
}

function normalizeDigits(text: string): string {
  const devanagariDigits = "०१२३४५६७८९";
  return text.replace(/[०-९]/g, (ch) => String(devanagariDigits.indexOf(ch)));
}

function normalizeText(input: string): string {
  return normalizeDigits(input)
    .toLowerCase()
    .replace(/[।|?!]/g, " ")
    .replace(
      /(\d+(?:\.\d+)?)\s*-\s*(second|seconds|sec|s|minute|minutes|min|m)\b/gi,
      "$1 $2",
    )
    .replace(
      /\b(one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty)\s*-\s*(second|seconds|minute|minutes)\b/gi,
      "$1 $2",
    )
    .replace(/(\d+(?:\.\d+)?)\s*-\s*(\d+(?:\.\d+)?)/g, "$1 to $2")
    .replace(/\s+/g, " ")
    .trim();
}

const LEADING_PREAMBLE_PATTERNS: RegExp[] = [
  /^(?:okay|ok|alright|so|well|hey|hi|hello|please|pls|bolcut|bhai|yaar|listen|sunno|dekho|अच्छा|प्लीज|प्लीज़|कृपया|हेलो|सुनो|देखो)[,!.\s]+/i,
  /^(?:what you need to do is|what i want you to do is|i want you to|i need you to|can you please|could you please|can you|could you|please|ek kaam karo|mujhe chahiye ki)[,!.\s]+/i,
];

function stripPreambles(text: string): string {
  let out = text.trim();
  for (let pass = 0; pass < 3; pass++) {
    let changed = false;
    for (const re of LEADING_PREAMBLE_PATTERNS) {
      const next = out.replace(re, "").trim();
      if (next !== out) {
        out = next;
        changed = true;
      }
    }
    if (!changed) break;
  }
  return out;
}

function isConversationalContextClause(rawClause: string): boolean {
  const clause = normalizeText(rawClause)
    .replace(/[.!?,।]+/g, "")
    .trim();
  if (!clause) return true;

  const patterns: RegExp[] = [
    /^(?:okay|ok|alright|so|well|please|pls|thanks|thank you|hey|hi|hello|bolcut|bhai|yaar|अच्छा|ठीक है|प्लीज|प्लीज़|कृपया|हेलो)$/,
    /^(?:what you need to do is|what i want you to do is|i want you to|i need you to|can you|could you|ek kaam karo|sunno|dekho)$/,
    /^(?:this is|it is|it's|we have|i have|yeh ek|ye ek)\s+(?:a|an)?\s*[\w\s:-]{0,30}\b(?:video|clip|recording|footage)\b$/,
    /^(?:this video is|the video is|video is)\s+(?:too\s+long|around\s+[\w\s]+long|[\w\s]+\s+long)$/,
    /^(?:i want it to look good|make it nice|keep the main content|preserve the main content|don't cut important parts|without removing (?:the )?important content|keep (?:the )?important content|do it properly|without any interventions)$/,
  ];

  return patterns.some((p) => p.test(clause));
}

function parseTimeTokenToMs(token: string, unitHint?: string): number | null {
  const clean = token.trim().toLowerCase();

  const colonMatch = clean.match(/^(\d+):(\d{1,2}(?:\.\d+)?)$/);
  if (colonMatch) {
    const mins = Number(colonMatch[1]);
    const secs = Number(colonMatch[2]);
    if (Number.isFinite(mins) && Number.isFinite(secs)) {
      return Math.round((mins * 60 + secs) * 1000);
    }
  }

  const parts = clean.split(/[\s-]+/).filter(Boolean);
  let value: number | null = null;

  if (parts.length === 1) {
    const p = parts[0]!;
    if (/^\d+(?:\.\d+)?$/.test(p)) {
      value = Number(p);
    } else if (p in NUMBER_WORDS) {
      value = NUMBER_WORDS[p]!;
    }
  } else if (parts.length === 2) {
    const a = NUMBER_WORDS[parts[0]!];
    const b = NUMBER_WORDS[parts[1]!];
    if (a !== undefined && b !== undefined && a >= 20 && b < 10) {
      value = a + b;
    }
  }

  if (value === null || !Number.isFinite(value) || value < 0) {
    return null;
  }

  const unit = (unitHint || "s").toLowerCase();
  if (unit.startsWith("ms") || unit.includes("milli")) {
    return Math.round(value);
  }
  if (unit === "m" || unit.startsWith("min") || unit.includes("मिनट")) {
    return Math.round(value * 60_000);
  }
  return Math.round(value * 1000);
}

const TIME_VALUE_PATTERN =
  "(\\d+:\\d{1,2}(?:\\.\\d+)?|\\d+(?:\\.\\d+)?|zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|thirteen|fourteen|fifteen|sixteen|seventeen|eighteen|nineteen|twenty|thirty|forty|fifty|sixty|half|ek|teen|char|chaar|paanch|panch|chhe|saat|aath|nau|das|pandrah|bees|tees|aadha|एक|दो|तीन|चार|पांच|पाँच|छह|सात|आठ|नौ|दस|पंद्रह|बीस|तीस)";
const TIME_UNIT_PATTERN =
  "(?:ms|milliseconds?|s|sec|seconds?|m|min|minutes?|सेकंड्स|सेकंड|सेकेंड|मिनट)?";

function extractAllTimeMs(clause: string): number[] {
  const regex = new RegExp(
    `(?:^|\\s)(${TIME_VALUE_PATTERN})\\s*(${TIME_UNIT_PATTERN})(?=\\s|$|[,.])`,
    "gi",
  );
  const results: number[] = [];
  let match: RegExpExecArray | null;
  while ((match = regex.exec(clause)) !== null) {
    const rawVal = match[1];
    const rawUnit = match[2];
    if (!rawVal) continue;
    const afterIdx = match.index + match[0].length;
    const nextChar = clause[afterIdx];
    if (nextChar === ":" || nextChar === "x") continue;
    const ms = parseTimeTokenToMs(rawVal, rawUnit);
    if (ms !== null) {
      results.push(ms);
    }
  }
  return results;
}

type ClauseOutcome =
  | { kind: "ignore" }
  | { kind: "op"; op: EditOperation; isCorrection?: boolean }
  | { kind: "ops"; ops: EditOperation[]; isCorrection?: boolean }
  | { kind: "filler_intent" }
  | { kind: "compact_intent"; targetDurationSec?: number }
  | { kind: "topic_cut_intent"; query: string }
  | { kind: "clarify"; reason: string; unsupported?: boolean };

function parseSingleClause(
  rawClause: string,
  context: PlanContext,
): ClauseOutcome {
  const stripped = stripPreambles(normalizeText(rawClause));
  if (!stripped || isConversationalContextClause(stripped)) {
    return { kind: "ignore" };
  }

  const isCorrection =
    /^(?:sorry|actually|wait|no|nahi|instead|make it)\b/i.test(stripped);
  const clause = stripped.replace(/^(?:sorry|actually|wait|no|nahi)\s+/i, "").trim();

  // Follow-up repeat ("do that again", "same again")
  if (
    /\b(do that again|repeat that|same again|aur ek baar|dobara)\b/i.test(clause) &&
    context.previousCommands &&
    context.previousCommands.length > 0
  ) {
    const prev = context.previousCommands[context.previousCommands.length - 1]!;
    return parseSingleClause(prev, { ...context, previousCommands: [] });
  }

  // 1. Undo
  if (
    /\b(undo|revert|roll\s*back|pichla\s+edit\s+(hatao|wapas|undo)|wapas\s+(jao|karo))\b/i.test(
      clause,
    ) ||
    clause.includes("अंडू") ||
    clause.includes("अनडू") ||
    clause.includes("वापस करो") ||
    clause.includes("पिछला एडिट")
  ) {
    return { kind: "op", op: { type: "undo" } };
  }

  // 2. Aspect ratio / Reel / Shorts / Square / Landscape
  if (
    /\b(9\s*:\s*16|instagram\s+reel|insta\s+reel|reel\s+format|reel\s+bana|reels?|youtube\s+shorts?|shorts\s+format|vertical|portrait)\b/i.test(
      clause,
    ) ||
    clause.includes("रील") ||
    clause.includes("शॉर्ट्स")
  ) {
    const framing = /\b(pad|letterbox|bars|fit)\b/i.test(clause) ? "pad" : "crop";
    return {
      kind: "op",
      op: { type: "set_aspect_ratio", aspectRatio: "9:16", framing },
      isCorrection,
    };
  }

  if (
    /\b(1\s*:\s*1|square|instagram\s+post)\b/i.test(clause) ||
    clause.includes("स्क्वायर")
  ) {
    const framing = /\b(pad|letterbox|bars|fit)\b/i.test(clause) ? "pad" : "crop";
    return {
      kind: "op",
      op: { type: "set_aspect_ratio", aspectRatio: "1:1", framing },
      isCorrection,
    };
  }

  if (/\b(16\s*:\s*9|widescreen|landscape|horizontal)\b/i.test(clause)) {
    const framing = /\b(pad|letterbox|bars|fit)\b/i.test(clause) ? "pad" : "crop";
    return {
      kind: "op",
      op: { type: "set_aspect_ratio", aspectRatio: "16:9", framing },
      isCorrection,
    };
  }

  // 3. Filler words / ums / uhs / stutters / Whisper "pillar words" intent
  if (
    /\b(filler\s*words?|pillar\s*words?|filter\s*words?|fillers|ums?|uhs?|umm+|uhh+|erms?|hesitations?|stutters?|repeated\s+(?:filler\s+)?words?|uh\s+sounds|um\s+sounds|bekar\s+words)\b/i.test(
      clause,
    ) ||
    clause.includes("फिलर")
  ) {
    return { kind: "filler_intent" };
  }

  // 4. Compact-video / shorten intent
  if (
    /\b(shorter|more\s+compact|compact|tighter|condense|trim\s+down|chhota\s+karo|chota\s+karo|compact\s+banao)\b/i.test(
      clause,
    ) ||
    /\breduce\b.*\bto\b/i.test(clause) ||
    clause.includes("छोटा") ||
    clause.includes("कॉम्पैक्ट")
  ) {
    // Check if user specified a target duration like "to around two minutes" / "to 90 seconds"
    const targetMatch = clause.match(
      /\b(?:to|around|about|approx(?:imately)?|under)\s+(.+)$/i,
    );
    let targetDurationSec: number | undefined;
    if (targetMatch?.[1]) {
      const targetTimes = extractAllTimeMs(targetMatch[1]);
      if (targetTimes.length > 0 && targetTimes[0]! >= 1000) {
        targetDurationSec = targetTimes[0]! / 1000;
      }
    }
    return { kind: "compact_intent", targetDurationSec };
  }

  // 5. Remove silence / pauses
  if (
    /\b(silences?|silent|pauses?|gaps?|dead\s*air|beech\s+ke\s+pause|khali\s+(jagah|hissa)|chuppi)\b/i.test(
      clause,
    ) ||
    clause.includes("साइलेंस") ||
    clause.includes("पॉज़") ||
    clause.includes("पॉज")
  ) {
    return {
      kind: "op",
      op: {
        type: "remove_silence",
        silenceThresholdDb: -35,
        minSilenceMs: 550,
        paddingMs: 120,
      },
    };
  }

  // 6. Reduce noise / denoise
  if (
    /\b(noise|denoise|de-noise|hiss|static|background\s+shor|shor\s+kam)\b/i.test(
      clause,
    ) ||
    clause.includes("नॉइज़") ||
    clause.includes("नॉइस") ||
    clause.includes("शोर")
  ) {
    const strength = /\b(strong|heavy|max|zyada)\b/i.test(clause)
      ? "strong"
      : /\b(light|gentle|thoda|halka)\b/i.test(clause)
        ? "light"
        : "medium";
    return {
      kind: "op",
      op: { type: "reduce_noise", strength },
      isCorrection,
    };
  }

  // 7. Normalize / clear audio / boost voice / enhance audio
  if (
    /\b(enhance|improve|polish|clean\s+up)\s+(?:the\s+|my\s+)?(?:audio|voice|sound)\b/i.test(
      clause,
    )
  ) {
    return {
      kind: "ops",
      ops: [
        { type: "reduce_noise", strength: "light" },
        { type: "normalize_audio", targetLufs: -16 },
      ],
      isCorrection,
    };
  }

  if (
    /\b(normalize|loudness|balance\s+(audio|volume)|voice\s+clear|voice\s+clearer|audio\s+clear|audio\s+clearer|clear\s+(?:the\s+|my\s+)?voice|enhance\s+(?:the\s+|my\s+)?voice|awaz\s+(clear|saaf|tez)|awaaz\s+(clear|saaf|tez)|meri\s+voice\s+clear|sound\s+clear)\b/i.test(
      clause,
    ) ||
    clause.includes("आवाज़") ||
    clause.includes("आवाज") ||
    (clause.includes("वॉइस") &&
      (clause.includes("क्लियर") || clause.includes("साफ") || clause.includes("साफ़")))
  ) {
    return {
      kind: "op",
      op: { type: "normalize_audio", targetLufs: -16 },
    };
  }

  // 8. Zoom segment
  if (/\b(zoom)\b/i.test(clause) || clause.includes("ज़ूम") || clause.includes("जूम")) {
    const scaleMatch = clause.match(/(\d+(?:\.\d+)?)\s*x\b/i);
    const scale = scaleMatch
      ? Math.min(3.0, Math.max(1.05, Number(scaleMatch[1])))
      : 1.25;

    const clauseWithoutScale = clause.replace(/\d+(?:\.\d+)?\s*x\b/gi, " ");
    const times = extractAllTimeMs(clauseWithoutScale);

    if (times.length >= 2) {
      const [startMs, endMs] = [times[0]!, times[1]!];
      if (endMs <= startMs) {
        return {
          kind: "clarify",
          reason: `Zoom end time (${(endMs / 1000).toFixed(1)}s) must be greater than start time (${(startMs / 1000).toFixed(1)}s).`,
        };
      }
      return {
        kind: "op",
        op: { type: "zoom", startMs, endMs, scale },
        isCorrection,
      };
    }

    return {
      kind: "clarify",
      reason:
        "Please specify the start and end timestamps for zoom (for example, 'Zoom 1.4x from 2s to 5s').",
    };
  }

  // 9. Trim start / Trim end / Cut segment / Topic-based cut
  const hasCutVerb =
    /\b(remove|cut|trim|delete|strip|crop\s+out|hata|hatao|kaat|kat|nikal)\b/i.test(
      clause,
    ) ||
    clause.includes("हटा") ||
    clause.includes("काट") ||
    clause.includes("रिमूव") ||
    clause.includes("कट") ||
    clause.includes("डिलीट") ||
    clause.includes("ट्रिम");

  // Topic/content-based cut check ("part where I introduce myself", "jahan maine introduction diya")
  const isTopicCut =
    /\b(part\s+where|section\s+where|segment\s+where|where\s+i|jahan\s+maine|jahan\s+main|introduce\s+myself|introduction|intro\s+part)\b/i.test(
      clause,
    ) ||
    clause.includes("इंट्रो") ||
    clause.includes("जहां मैंने");

  if (hasCutVerb && isTopicCut) {
    return { kind: "topic_cut_intent", query: rawClause.trim() };
  }

  // Handle Hindi/English relative-clause topic references split across a comma,
  // e.g. "Jahan maine introduction diya hai, woh part hata do"
  if (!hasCutVerb && isTopicCut) {
    return { kind: "topic_cut_intent", query: rawClause.trim() };
  }

  if (
    hasCutVerb &&
    /\b(woh\s+part|vo\s+part|that\s+part|usko|use)\b/i.test(clause) &&
    extractAllTimeMs(clause).length === 0
  ) {
    return { kind: "ignore" };
  }

  if (hasCutVerb || (isCorrection && extractAllTimeMs(clause).length > 0)) {
    const isStart =
      /\b(first|start|starting|beginning|shuru|shuruat|initial|intro)\b/i.test(
        clause,
      ) ||
      clause.includes("शुरू") ||
      clause.includes("स्टार्टिंग") ||
      clause.includes("फर्स्ट");
    const isEnd =
      /\b(last|end|ending|aakhri|akhri|outro|ant)\b/i.test(clause) ||
      clause.includes("आखिरी") ||
      clause.includes("लास्ट") ||
      clause.includes("एंड");

    const rangeExplicit =
      /\b(from|between)\b.*\b(to|and)\b/i.test(clause) ||
      /\bse\b.*\b(tak|cut|hata|remove)\b/i.test(clause) ||
      /\d+\s+to\s+\d+/.test(clause) ||
      /(?:^|\s)से(?:\s|$)/.test(clause);

    const timeClause = clause.replace(/(हटा|काट|कर|निकाल|बना|रिमूव)\s+दो(?=\s|$)/g, "$1");
    const times = extractAllTimeMs(timeClause);

    if (rangeExplicit && times.length >= 2) {
      const [startMs, endMs] = [times[0]!, times[1]!];
      if (endMs <= startMs) {
        return {
          kind: "clarify",
          reason: `Cut end time (${(endMs / 1000).toFixed(1)}s) must be after start time (${(startMs / 1000).toFixed(1)}s).`,
        };
      }
      return {
        kind: "op",
        op: { type: "cut_segment", startMs, endMs },
        isCorrection,
      };
    }

    if (isStart && !isEnd) {
      if (times.length >= 1 && times[0]! > 0) {
        return {
          kind: "op",
          op: { type: "trim_start", durationMs: times[0]! },
          isCorrection,
        };
      }
      return {
        kind: "clarify",
        reason: "How many seconds should be removed from the start?",
      };
    }

    if (isEnd && !isStart) {
      if (times.length >= 1 && times[0]! > 0) {
        return {
          kind: "op",
          op: { type: "trim_end", durationMs: times[0]! },
          isCorrection,
        };
      }
      return {
        kind: "clarify",
        reason: "How many seconds should be removed from the end?",
      };
    }

    if (times.length >= 2) {
      const [startMs, endMs] = [times[0]!, times[1]!];
      if (endMs > startMs) {
        return {
          kind: "op",
          op: { type: "cut_segment", startMs, endMs },
          isCorrection,
        };
      }
    }

    if (isCorrection && times.length === 1 && times[0]! > 0) {
      return {
        kind: "op",
        op: { type: "trim_start", durationMs: times[0]! },
        isCorrection: true,
      };
    }

    return {
      kind: "clarify",
      reason: `Please specify the timestamps or section to cut for "${rawClause.trim()}".`,
    };
  }

  // Unsupported visual/creative operations explicitly recognized so they're reported honestly
  if (
    /\b(music|song|bgm|captions?|subtitles?|stickers?|transitions?|filters?|effects?|vfx|speed|slow\s*mo|fast\s*forward|text\s+overlay|b-roll)\b/i.test(
      clause,
    )
  ) {
    return {
      kind: "clarify",
      unsupported: true,
      reason: `"${rawClause.trim()}" is not supported yet (BolCut supports trim, cut, silence/filler removal, voice clarity, noise reduction, zoom, aspect ratio, and undo).`,
    };
  }

  return {
    kind: "clarify",
    reason: `Could not map "${rawClause.trim()}" to a supported edit.`,
  };
}

function splitConversationalClauses(text: string): string[] {
  const normalized = normalizeDigits(text).trim();
  if (!normalized) return [];

  // Protect decimal numbers like "2.5" and mm:ss like "1:30" while splitting on sentence periods
  const protectedDecimals = normalized.replace(/(\d)\.(\d)/g, "$1__DEC__$2");
  const protectedBetween = protectedDecimals.replace(
    /\bbetween\s+([^\n.;]+?)\s+and\s+([^\s.,;]+)/gi,
    "between $1 __BETWEEN_AND__ $2",
  );

  // Split on sentence boundaries (periods, newlines, semicolons) AND compound conjunctions
  const rawParts = protectedBetween
    .split(
      /\s*(?:[.;\n]+|,|\band\b|\bthen\b|\baur\b|\bphir\b|\bfir\b|और|फिर)\s*/i,
    )
    .map((p) =>
      p
        .replace(/__DEC__/g, ".")
        .replace(/__BETWEEN_AND__/g, "and")
        .trim(),
    )
    .filter(Boolean);

  // Merge orphan Whisper comma splits like "Remove first, two seconds" -> "Remove first two seconds"
  const mergedParts: string[] = [];
  for (const part of rawParts) {
    const prev = mergedParts[mergedParts.length - 1];
    if (
      prev &&
      /^(?:remove|cut|trim|delete)\s+(?:the\s+)?(?:first|last|start|starting|end|ending)$/i.test(
        prev,
      ) &&
      /^(?:\d+(?:\.\d+)?|one|two|three|four|five|six|seven|eight|nine|ten|fifteen|twenty|thirty|ek|do|teen|char|paanch|das)\s*(?:s|sec|seconds?|m|min|minutes?)?$/i.test(
        part,
      )
    ) {
      mergedParts[mergedParts.length - 1] = `${prev} ${part}`;
    } else {
      mergedParts.push(part);
    }
  }

  return mergedParts.length > 0 ? mergedParts : [normalized];
}

function dedupeOperations(ops: EditOperation[]): EditOperation[] {
  const result: EditOperation[] = [];
  for (const op of ops) {
    if (op.type === "remove_silence" && result.some((r) => r.type === "remove_silence")) {
      continue;
    }
    if (op.type === "normalize_audio" && result.some((r) => r.type === "normalize_audio")) {
      continue;
    }
    if (op.type === "reduce_noise" && result.some((r) => r.type === "reduce_noise")) {
      continue;
    }
    result.push(op);
  }

  // Canonical order so source-timeline cuts execute before remove_silence in a single FFmpeg pass
  const orderRank: Record<EditOperation["type"], number> = {
    undo: 0,
    trim_start: 1,
    trim_end: 1,
    cut_segment: 2,
    remove_silence: 3,
    zoom: 4,
    set_aspect_ratio: 5,
    reduce_noise: 6,
    normalize_audio: 7,
  };
  return [...result].sort((a, b) => orderRank[a.type] - orderRank[b.type]);
}

export function planEditCommandDeterministically(
  commandText: string,
  metadataOrContext?: VideoMetadata | PlanContext,
): CommandPlanResult {
  const context: PlanContext =
    metadataOrContext && "durationSec" in metadataOrContext
      ? { metadata: metadataOrContext }
      : (metadataOrContext ?? {});

  const metadata = context.metadata;
  const trimmed = commandText.trim();

  if (!trimmed) {
    return CommandPlanResultSchema.parse({
      status: "clarification_needed",
      operations: [],
      explanation: "Empty instruction.",
      clarification: "Please speak or type an editing instruction.",
      provider: "deterministic",
    });
  }

  const clauses = splitConversationalClauses(trimmed);
  const operations: EditOperation[] = [];
  const clarities: string[] = [];
  const unsupportedNotes: string[] = [];
  const proposedCuts: CutCandidate[] = [];
  const warnings: string[] = [];

  let wantsFillers = false;
  let wantsCompact = false;
  let compactTargetSec: number | undefined;
  const topicQueries: string[] = [];

  for (const clause of clauses) {
    const outcome = parseSingleClause(clause, context);
    switch (outcome.kind) {
      case "ignore":
        break;
      case "op":
        if (outcome.isCorrection && operations.length > 0) {
          // Replace the last operation of matching family
          const idx = operations.length - 1;
          operations[idx] = outcome.op;
        } else {
          operations.push(outcome.op);
        }
        break;
      case "ops":
        operations.push(...outcome.ops);
        break;
      case "filler_intent":
        wantsFillers = true;
        break;
      case "compact_intent":
        wantsCompact = true;
        if (outcome.targetDurationSec !== undefined) {
          compactTargetSec = outcome.targetDurationSec;
        }
        break;
      case "topic_cut_intent":
        topicQueries.push(outcome.query);
        break;
      case "clarify":
        if (outcome.unsupported) {
          unsupportedNotes.push(outcome.reason);
        } else {
          clarities.push(outcome.reason);
        }
        break;
    }
  }

  let requiresTranscript = false;

  // Handle compact-video intent safely via pause removal + filler-word cuts
  if (wantsCompact) {
    if (metadata?.hasAudio) {
      operations.push({
        type: "remove_silence",
        silenceThresholdDb: -35,
        minSilenceMs: 550,
        paddingMs: 120,
      });
      wantsFillers = true;
    } else if (metadata && !metadata.hasAudio) {
      warnings.push(
        "This video has no audio track, so automatic pause and filler-word compaction cannot detect spoken gaps. Specify timestamp cuts like 'Remove from 10s to 20s' instead.",
      );
    }
  }

  // Handle filler words & topic cuts using uploaded-video transcript
  if (wantsFillers || topicQueries.length > 0) {
    if (metadata && !metadata.hasAudio) {
      unsupportedNotes.push("Cannot detect spoken filler words or dialogue on a video without audio.");
    } else if (!context.transcript || context.transcript.status !== "completed") {
      requiresTranscript = true;
    } else if (metadata) {
      if (wantsFillers) {
        const fillerCuts = findFillerWordCuts(
          context.transcript,
          metadata,
          context.timelineMap,
        );
        if (fillerCuts.length > 0) {
          proposedCuts.push(...fillerCuts);
          for (const cut of fillerCuts) {
            operations.push({
              type: "cut_segment",
              startMs: cut.startMs,
              endMs: cut.endMs,
            });
          }
        } else {
          warnings.push(
            "No clear spoken filler words (e.g., um, uh, repeated words) were detected in the transcript.",
          );
        }
      }

      for (const query of topicQueries) {
        const topicCuts = findTopicCutCandidates(
          context.transcript,
          query,
          metadata,
          context.timelineMap,
        );
        if (topicCuts.length > 0) {
          proposedCuts.push(...topicCuts);
          for (const cut of topicCuts) {
            operations.push({
              type: "cut_segment",
              startMs: cut.startMs,
              endMs: cut.endMs,
            });
          }
        } else {
          clarities.push(
            `I transcribed the audio (${context.transcript.segments.length} segments) but couldn't confidently match "${query}" to a spoken segment. Try naming exact words you spoke or giving timestamps.`,
          );
        }
      }
    }
  }

  const dedupedOps = dedupeOperations(operations);

  // If nothing actionable was found at all -> clarification_needed
  if (dedupedOps.length === 0 && !requiresTranscript) {
    const combinedMsg = [...unsupportedNotes, ...clarities].join(" ").trim();
    return CommandPlanResultSchema.parse({
      status: "clarification_needed",
      operations: [],
      explanation: "Instruction requires clarification.",
      clarification:
        combinedMsg ||
        "Please clarify what edit you'd like (for example, trim start/end, cut timestamps, remove pauses, enhance voice, or change aspect ratio).",
      provider: "deterministic",
      unsupportedNotes: unsupportedNotes.length > 0 ? unsupportedNotes : undefined,
      warnings: warnings.length > 0 ? warnings : undefined,
    });
  }

  if (dedupedOps.some((op) => op.type === "undo") && dedupedOps.length > 1) {
    return CommandPlanResultSchema.parse({
      status: "clarification_needed",
      operations: [],
      explanation: "Undo cannot be combined with other edits.",
      clarification: "Please run 'Undo the last edit' by itself.",
      provider: "deterministic",
    });
  }

  // Validate deterministic operations against metadata (excluding multi-cut batch overlap check handled cleanly)
  if (metadata && dedupedOps.every((op) => op.type !== "undo")) {
    const nonCutOps = dedupedOps.filter((op) => op.type !== "cut_segment");
    const cutOps = dedupedOps.filter((op) => op.type === "cut_segment");

    // Validate cuts directly against current metadata bounds
    for (const cut of cutOps) {
      if (cut.endMs > durationSecToMs(metadata.durationSec)) {
        return CommandPlanResultSchema.parse({
          status: "clarification_needed",
          operations: [],
          explanation: "Cut range exceeds video duration.",
          clarification: `Cut end ${(cut.endMs / 1000).toFixed(2)}s exceeds current video duration (${metadata.durationSec.toFixed(2)}s).`,
          provider: "deterministic",
        });
      }
    }

    if (nonCutOps.length > 0 && cutOps.length === 0) {
      try {
        validateOperationsSequence(nonCutOps, metadata);
      } catch (err) {
        const msg =
          err instanceof EditValidationError
            ? err.message
            : "Edit parameters are invalid for this video.";
        return CommandPlanResultSchema.parse({
          status: "clarification_needed",
          operations: [],
          explanation: "Edit does not fit current video metadata.",
          clarification: `${msg} (Current video duration: ${(
            durationSecToMs(metadata.durationSec) / 1000
          ).toFixed(2)}s)`,
          provider: "deterministic",
        });
      }
    }
  }

  // Estimate resulting duration when cuts/compaction are proposed
  const originalDurationSec = metadata?.durationSec;
  let estimatedDurationSec = originalDurationSec;
  if (originalDurationSec !== undefined) {
    const cutSavingsSec = proposedCuts.reduce(
      (sum, c) => sum + (c.endMs - c.startMs) / 1000,
      0,
    );
    const silenceSavingsSec = dedupedOps.some((o) => o.type === "remove_silence")
      ? (context.estimatedSilenceSavingsSec ?? 0)
      : 0;
    const trimSavingsSec = dedupedOps.reduce((sum, op) => {
      if (op.type === "trim_start" || op.type === "trim_end") {
        return sum + op.durationMs / 1000;
      }
      if (op.type === "cut_segment" && proposedCuts.length === 0) {
        return sum + (op.endMs - op.startMs) / 1000;
      }
      return sum;
    }, 0);

    estimatedDurationSec = Math.max(
      0.5,
      Math.round((originalDurationSec - cutSavingsSec - silenceSavingsSec - trimSavingsSec) * 100) /
        100,
    );

    if (compactTargetSec !== undefined && estimatedDurationSec > compactTargetSec + 5) {
      warnings.push(
        `Safe pause and filler-word cuts reduce this clip from ${originalDurationSec.toFixed(1)}s to ~${estimatedDurationSec.toFixed(1)}s. Reaching ${compactTargetSec.toFixed(0)}s would require cutting spoken content — review the transcript or specify sections to remove.`,
      );
    }
  }

  const isProposal =
    requiresTranscript ||
    wantsCompact ||
    proposedCuts.length > 0 ||
    unsupportedNotes.length > 0 ||
    clarities.length > 0 ||
    warnings.length > 0;

  const explanationParts: string[] = [];
  if (dedupedOps.some((o) => o.type === "remove_silence")) {
    explanationParts.push("Remove long silent pauses");
  }
  if (proposedCuts.length > 0) {
    explanationParts.push(`Cut ${proposedCuts.length} detected transcript segment(s)`);
  }
  for (const op of dedupedOps) {
    if (op.type === "remove_silence" || (op.type === "cut_segment" && proposedCuts.length > 0)) {
      continue;
    }
    explanationParts.push(describeOperation(op));
  }

  return CommandPlanResultSchema.parse({
    status: isProposal ? "proposal" : "planned",
    operations: dedupedOps,
    explanation:
      explanationParts.join(" → ") ||
      "Transcribing video audio to identify matching segments.",
    clarification: clarities.length > 0 ? clarities.join(" ") : undefined,
    provider: "deterministic",
    requiresTranscript: requiresTranscript || undefined,
    proposedCuts: proposedCuts.length > 0 ? proposedCuts : undefined,
    originalDurationSec,
    estimatedDurationSec,
    warnings: warnings.length > 0 ? warnings : undefined,
    unsupportedNotes: unsupportedNotes.length > 0 ? unsupportedNotes : undefined,
  });
}

const LlmPlanResponseSchema = z.object({
  status: z.enum(["planned", "proposal", "clarification_needed"]),
  operations: z.array(EditOperationSchema).default([]),
  proposedCuts: z
    .array(
      z.object({
        startMs: z.number().int().nonnegative(),
        endMs: z.number().int().positive(),
        reason: z.string(),
        textSnippet: z.string().optional(),
        confidence: z.enum(["high", "medium"]).default("medium"),
      }),
    )
    .optional(),
  explanation: z.string().optional(),
  clarification: z.string().optional(),
  warnings: z.array(z.string()).optional(),
  unsupportedNotes: z.array(z.string()).optional(),
});

function buildLlmSystemPrompt(context: PlanContext, fallback?: CommandPlanResult): string {
  const meta = context.metadata;
  const durationMs = meta ? durationSecToMs(meta.durationSec) : null;
  const effectiveDurationMs = durationMs ?? 3_600_000;
  let transcriptBudget = 28_000;
  const transcriptLines: string[] = [];

  for (const seg of context.transcript?.segments ?? []) {
    const segSourceStart = Math.round(seg.start * 1000);
    const segSourceEnd = Math.round(seg.end * 1000);
    const words = seg.words ?? [];

    let line = "";
    if (words.length > 0) {
      const mappedWords: string[] = [];
      for (const w of words) {
        const mappedWord = mapSourceRangeToCurrentTimeline(
          w.startMs,
          w.endMs,
          context.timelineMap,
          effectiveDurationMs,
          50,
        );
        if (!mappedWord) continue;
        mappedWords.push(`${w.word.trim()}@${mappedWord.startMs}-${mappedWord.endMs}`);
      }
      if (mappedWords.length === 0) continue;
      line = mappedWords.join(" ");
    } else {
      const mappedSeg = mapSourceRangeToCurrentTimeline(
        segSourceStart,
        segSourceEnd,
        context.timelineMap,
        effectiveDurationMs,
        50,
      );
      if (!mappedSeg) continue;
      line = `[${mappedSeg.startMs}-${mappedSeg.endMs}ms] ${seg.text}`;
    }

    if (transcriptBudget - line.length < 0 && transcriptLines.length >= 12) {
      break;
    }
    transcriptBudget -= line.length;
    transcriptLines.push(line);
  }

  const fallbackHint =
    fallback && fallback.operations.length > 0
      ? `Baseline deterministic operations: ${JSON.stringify(fallback.operations)}. You may keep, refine, add, or replace cuts based on the transcript.`
      : "";

  return [
    "You are BolCut's AI video editing planner. Translate English, Hindi, or Hinglish voice commands into strict JSON editing plans.",
    "Never generate shell commands or FFmpeg flags. Output ONLY one valid JSON object.",
    "Supported operation schemas (timestamps in integer milliseconds):",
    '- {"type":"trim_start","durationMs":int}',
    '- {"type":"trim_end","durationMs":int}',
    '- {"type":"cut_segment","startMs":int,"endMs":int}',
    '- {"type":"remove_silence","silenceThresholdDb":-35,"minSilenceMs":450,"paddingMs":100}',
    '- {"type":"normalize_audio","targetLufs":-16}',
    '- {"type":"reduce_noise","strength":"light"|"medium"|"strong"}',
    '- {"type":"zoom","startMs":int,"endMs":int,"scale":1.25}',
    '- {"type":"set_aspect_ratio","aspectRatio":"16:9"|"9:16"|"1:1","framing":"crop"|"pad"}',
    '- {"type":"undo"}',
    "JSON output format (keep JSON compact — avoid prose filler; proposedCuts may be omitted if operations already lists cut_segment):",
    '{"status":"planned"|"proposal"|"clarification_needed","operations":[...],"explanation":"short 1-line summary","clarification":"...","warnings":[],"unsupportedNotes":[]}',
    "Editing rules:",
    "1. When cutting 'ums', 'uhs', filler words, stutters, or false starts, inspect the word@startMs-endMs timestamps and emit non-overlapping cut_segment ops (shrink bounds by ~15-20ms if tightly adjacent to spoken words so speech isn't clipped).",
    "2. Put cut_segment operations BEFORE remove_silence so all source-timeline cuts run in a single FFmpeg pass.",
    "3. When asked to remove pauses/silences or make a video shorter/compact, include remove_silence (with minSilenceMs 450, paddingMs 100) AND filler/false-start cuts without cutting core educational/meaningful content.",
    "4. Use status='proposal' whenever cut_segment (from transcript) or remove_silence compacting is included so the user can review cuts; use status='planned' for direct timestamp/audio/aspect edits.",
    "5. Unsupported visual effects (background music, captions, stickers, VFX) go in unsupportedNotes rather than inventing fake ops; still execute all supported parts of the request cleanly.",
    durationMs ? `Active video: durationMs=${durationMs}, width=${meta?.width}, height=${meta?.height}, hasAudio=${meta?.hasAudio}, revision=${context.activeRevisionNumber ?? 0}.` : "",
    context.previousCommands?.length
      ? `Previous commands: ${context.previousCommands.slice(-3).join(" | ")}`
      : "",
    fallbackHint,
    transcriptLines.length > 0 ? `Video transcript (with word ms timestamps):\n${transcriptLines.join("\n")}` : "",
  ]
    .filter(Boolean)
    .join("\n");
}

type ProbeResult =
  | { ok: true; result: CommandPlanResult }
  | { ok: false; diagnostic: string };

type ChatTurn = { role: "user" | "assistant"; content: string };

type ModelInvokeOutcome =
  | { ok: true; text: string }
  | { ok: false; retryNextModel: boolean };

const DEFAULT_OPENROUTER_FRONTIER_MODELS = [
  "anthropic/claude-haiku-4.5",
  "google/gemini-2.5-flash",
  "openai/gpt-4o-mini",
];

const DEFAULT_OPENROUTER_FREE_MODELS = [
  "openrouter/free",
  "meta-llama/llama-3.3-70b-instruct:free",
  "qwen/qwen-2.5-72b-instruct:free",
  "google/gemma-3-27b-it:free",
  "mistralai/mistral-small-3.1-24b-instruct:free",
];

function resolveOpenRouterModels(): string[] {
  const custom = process.env.OPENROUTER_MODELS?.split(",")
    .map((m) => m.trim())
    .filter(Boolean);
  if (custom && custom.length > 0) {
    return Array.from(new Set(custom));
  }
  const single = process.env.OPENROUTER_MODEL?.trim();
  const freeOnly = process.env.OPENROUTER_FREE_ONLY === "true";
  const list = [
    ...(single ? [single] : []),
    ...(freeOnly ? [] : DEFAULT_OPENROUTER_FRONTIER_MODELS),
    ...DEFAULT_OPENROUTER_FREE_MODELS,
  ];
  return Array.from(new Set(list));
}

function validateLlmResult(
  rawJsonText: string,
  provider: "claude" | "openrouter" | "cloudflare" | "ollama",
  fallback: CommandPlanResult,
  context: PlanContext,
  modelUsed?: string,
): ProbeResult {
  const metadata = context.metadata;
  const jsonMatch = rawJsonText.match(/\{[\s\S]*\}/);
  if (!jsonMatch) {
    return { ok: false, diagnostic: "No JSON object found in output." };
  }

  let parsedJson: unknown;
  try {
    parsedJson = JSON.parse(jsonMatch[0]);
  } catch (err) {
    return {
      ok: false,
      diagnostic: `Malformed JSON (${err instanceof Error ? err.message : "parse error"}). Ensure valid compact JSON without trailing truncation.`,
    };
  }
  const parsed = LlmPlanResponseSchema.safeParse(parsedJson);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    return {
      ok: false,
      diagnostic: `Schema validation failed at ${issue?.path.join(".") || "root"}: ${issue?.message ?? "invalid fields"}.`,
    };
  }

  const data = parsed.data;
  if (data.status === "clarification_needed" || data.operations.length === 0) {
    return {
      ok: true,
      result: CommandPlanResultSchema.parse({
        status: "clarification_needed",
        operations: [],
        explanation: data.explanation || "Instruction requires clarification.",
        clarification: data.clarification || fallback.clarification,
        provider,
        modelUsed,
        warnings: data.warnings,
        unsupportedNotes: data.unsupportedNotes,
      }),
    };
  }

  const maxDurationMs = metadata ? durationSecToMs(metadata.durationSec) : null;
  let candidateOps = data.operations.filter((op) => {
    if (op.type === "cut_segment") {
      if (op.endMs - op.startMs < 50) return false;
      if (maxDurationMs !== null && op.endMs > maxDurationMs) return false;
    }
    return true;
  });

  // Compose step (Harness pattern): merge any high-confidence deterministic filler cuts
  // not covered by the model so fast/free models never miss verbatim "um"/"uh" tokens.
  const highConfFillers = (fallback.proposedCuts ?? []).filter((c) => c.confidence === "high");
  const modelCuts = candidateOps.filter(
    (o): o is Extract<EditOperation, { type: "cut_segment" }> => o.type === "cut_segment",
  );
  const extraFillers: CutCandidate[] = [];
  for (const filler of highConfFillers) {
    const overlapsModel = modelCuts.some(
      (m) => !(filler.endMs <= m.startMs || filler.startMs >= m.endMs),
    );
    if (!overlapsModel) {
      extraFillers.push(filler);
      candidateOps = [
        ...candidateOps,
        { type: "cut_segment", startMs: filler.startMs, endMs: filler.endMs },
      ];
    }
  }

  const sanitizedOps = dedupeOperations(candidateOps);
  if (sanitizedOps.length === 0) {
    return {
      ok: false,
      diagnostic:
        "All candidate operations were filtered as out-of-range or invalid micro-cuts (< 50ms).",
    };
  }

  if (metadata && sanitizedOps.every((o) => o.type !== "undo")) {
    const nonCuts = sanitizedOps.filter((o) => o.type !== "cut_segment");
    if (nonCuts.length > 0 && sanitizedOps.length === nonCuts.length) {
      validateOperationsSequence(nonCuts, metadata);
    }
  }

  const cutOps = sanitizedOps.filter(
    (o): o is Extract<EditOperation, { type: "cut_segment" }> => o.type === "cut_segment",
  );
  const baseProposed: CutCandidate[] =
    data.proposedCuts && data.proposedCuts.length > 0
      ? data.proposedCuts.filter(
          (c) => c.endMs > c.startMs && (maxDurationMs === null || c.endMs <= maxDurationMs),
        )
      : cutOps.map((c) => ({
          startMs: c.startMs,
          endMs: c.endMs,
          reason: "Selected by AI planner",
          confidence: "medium" as const,
        }));
  const mergedProposed = [...baseProposed, ...extraFillers].sort(
    (a, b) => a.startMs - b.startMs,
  );
  const proposedCuts: CutCandidate[] | undefined =
    mergedProposed.length > 0 ? mergedProposed : undefined;

  const originalDurationSec = metadata?.durationSec;
  let estimatedDurationSec = originalDurationSec;
  if (originalDurationSec !== undefined) {
    const cutSavingsSec = cutOps.reduce((sum, c) => sum + (c.endMs - c.startMs) / 1000, 0);
    const silenceSavingsSec = sanitizedOps.some((o) => o.type === "remove_silence")
      ? (context.estimatedSilenceSavingsSec ?? 0)
      : 0;
    const trimSavingsSec = sanitizedOps.reduce((sum, op) => {
      if (op.type === "trim_start" || op.type === "trim_end") {
        return sum + op.durationMs / 1000;
      }
      return sum;
    }, 0);
    estimatedDurationSec = Math.max(
      0.5,
      Math.round((originalDurationSec - cutSavingsSec - silenceSavingsSec - trimSavingsSec) * 100) /
        100,
    );
  }

  return {
    ok: true,
    result: CommandPlanResultSchema.parse({
      status: data.status,
      operations: sanitizedOps,
      proposedCuts: proposedCuts && proposedCuts.length > 0 ? proposedCuts : undefined,
      explanation:
        data.explanation || sanitizedOps.map(describeOperation).join(" → "),
      clarification: data.clarification,
      provider,
      modelUsed,
      originalDurationSec,
      estimatedDurationSec,
      warnings: data.warnings,
      unsupportedNotes: data.unsupportedNotes,
    }),
  };
}

/**
 * Shared Propose -> Probe -> Repair -> Compose harness loop across OpenRouter,
 * Anthropic Claude, and local Ollama models.
 */
async function runHarnessedChat(
  provider: "openrouter" | "claude" | "cloudflare" | "ollama",
  models: string[],
  commandText: string,
  context: PlanContext,
  fallback: CommandPlanResult,
  invokeModel: (
    model: string,
    systemPrompt: string,
    messages: ChatTurn[],
    signal: AbortSignal,
  ) => Promise<ModelInvokeOutcome>,
  timeoutMs: number,
): Promise<CommandPlanResult | null> {
  const systemPrompt = buildLlmSystemPrompt(context, fallback);

  for (const model of models) {
    const messages: ChatTurn[] = [{ role: "user", content: commandText }];

    for (let attempt = 0; attempt < 2; attempt++) {
      const controller = new AbortController();
      const timeout = setTimeout(() => controller.abort(), timeoutMs);
      try {
        const outcome = await invokeModel(
          model,
          systemPrompt,
          messages,
          controller.signal,
        );
        if (!outcome.ok) {
          if (outcome.retryNextModel) break;
          return null;
        }
        const probe = validateLlmResult(
          outcome.text,
          provider,
          fallback,
          context,
          model,
        );
        if (probe.ok) return probe.result;

        messages.push({ role: "assistant", content: outcome.text });
        messages.push({
          role: "user",
          content: `Probe check failed: ${probe.diagnostic} Output ONLY one valid compact JSON object matching the exact BolCut schema, with no markdown fences and no extra fields.`,
        });
      } catch {
        break;
      } finally {
        clearTimeout(timeout);
      }
    }
  }
  return null;
}

async function tryOpenRouterPlanner(
  commandText: string,
  context: PlanContext,
  fallback: CommandPlanResult,
  freeModel?: "openrouter/free" | "nvidia/nemotron-3-ultra-550b-a55b:free",
): Promise<CommandPlanResult | null> {
  const apiKey = process.env.OPENROUTER_API_KEY?.trim();
  if (!apiKey) return null;

  const baseUrl = (freeModel ? "https://openrouter.ai/api/v1" : process.env.OPENROUTER_BASE_URL?.trim() || "https://openrouter.ai/api/v1").replace(
    /\/$/,
    "",
  );
  const models = freeModel ? [freeModel] : resolveOpenRouterModels();

  return runHarnessedChat(
    "openrouter",
    models,
    commandText,
    context,
    fallback,
    async (model, systemPrompt, messages, signal) => {
      const res = await fetch(`${baseUrl}/chat/completions`, {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${apiKey}`,
          "http-referer": process.env.OPENROUTER_REFERER?.trim() || "https://bolcut.local",
          "x-title": "BolCut Video Editor Harness",
        },
        body: JSON.stringify({
          model,
          max_tokens: 4096,
          temperature: 0.1,
          messages: [{ role: "system", content: systemPrompt }, ...messages],
          ...(freeModel ? { provider: { max_price: { prompt: 0, completion: 0, request: 0, image: 0 } } } : {}),
        }),
      });
      if (!res.ok) {
        // 401/403 means invalid key; 402/404/429/5xx cascades cleanly to next frontier or `:free` model
        const retryNextModel = res.status !== 401 && res.status !== 403;
        return { ok: false, retryNextModel };
      }
      const body = (await res.json()) as {
        choices?: Array<{ message?: { content?: string } }>;
      };
      const text = body.choices?.[0]?.message?.content?.trim();
      return text ? { ok: true, text } : { ok: false, retryNextModel: true };
    },
    22_000,
  );
}

async function tryClaudePlanner(
  commandText: string,
  context: PlanContext,
  fallback: CommandPlanResult,
): Promise<CommandPlanResult | null> {
  const apiKey = process.env.ANTHROPIC_API_KEY?.trim();
  if (!apiKey) return null;

  const modelCandidates = [
    process.env.ANTHROPIC_MODEL?.trim(),
    "claude-haiku-4-5-20251001",
    "claude-sonnet-4-20250514",
  ].filter((m, idx, arr): m is string => Boolean(m) && arr.indexOf(m) === idx);

  return runHarnessedChat(
    "claude",
    modelCandidates,
    commandText,
    context,
    fallback,
    async (model, systemPrompt, messages, signal) => {
      const res = await fetch("https://api.anthropic.com/v1/messages", {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          "x-api-key": apiKey,
          "anthropic-version": "2023-06-01",
        },
        body: JSON.stringify({
          model,
          max_tokens: 4096,
          system: systemPrompt,
          messages,
        }),
      });
      if (!res.ok) {
        return { ok: false, retryNextModel: res.status === 404 || res.status >= 500 || res.status === 429 };
      }
      const body = (await res.json()) as {
        content?: Array<{ type: string; text?: string }>;
      };
      const text = body.content?.find((c) => c.type === "text")?.text?.trim();
      return text ? { ok: true, text } : { ok: false, retryNextModel: true };
    },
    25_000,
  );
}

async function tryOllamaPlanner(
  commandText: string,
  context: PlanContext,
  fallback: CommandPlanResult,
): Promise<CommandPlanResult | null> {
  const baseUrl = process.env.OLLAMA_BASE_URL?.trim();
  if (!baseUrl) return null;

  const models = (process.env.OLLAMA_MODELS || process.env.OLLAMA_MODEL || "llama3.2")
    .split(",")
    .map((m) => m.trim())
    .filter(Boolean);

  return runHarnessedChat(
    "ollama",
    models.length > 0 ? models : ["llama3.2"],
    commandText,
    context,
    fallback,
    async (model, systemPrompt, messages, signal) => {
      const res = await fetch(`${baseUrl.replace(/\/$/, "")}/api/chat`, {
        method: "POST",
        signal,
        headers: { "content-type": "application/json" },
        body: JSON.stringify({
          model,
          stream: false,
          format: "json",
          messages: [{ role: "system", content: systemPrompt }, ...messages],
        }),
      });
      if (!res.ok) {
        return { ok: false, retryNextModel: true };
      }
      const body = (await res.json()) as {
        message?: { content?: string };
      };
      const text = body.message?.content?.trim();
      return text ? { ok: true, text } : { ok: false, retryNextModel: true };
    },
    14_000,
  );
}

async function tryCloudflareWorkersAiPlanner(
  commandText: string,
  context: PlanContext,
  fallback: CommandPlanResult,
): Promise<CommandPlanResult | null> {
  const edgeUrl = process.env.CF_WORKERS_AI_URL?.trim();
  const edgeSecret = process.env.CF_EDGE_AI_SECRET?.trim();
  if (!edgeUrl || !edgeSecret) return null;

  const models = [
    process.env.CF_WORKERS_AI_MODEL?.trim(),
    "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
    "@cf/qwen/qwen2.5-coder-32b-instruct",
  ].filter((m, idx, arr): m is string => Boolean(m) && arr.indexOf(m) === idx);

  return runHarnessedChat(
    "cloudflare",
    models,
    commandText,
    context,
    fallback,
    async (model, systemPrompt, messages, signal) => {
      const res = await fetch(edgeUrl, {
        method: "POST",
        signal,
        headers: {
          "content-type": "application/json",
          authorization: `Bearer ${edgeSecret}`,
        },
        body: JSON.stringify({
          model,
          max_tokens: 2048,
          temperature: 0.1,
          messages: [{ role: "system", content: systemPrompt }, ...messages],
        }),
      });
      if (!res.ok) {
        return { ok: false, retryNextModel: res.status !== 401 && res.status !== 403 };
      }
      const body = (await res.json()) as { text?: string };
      const text = body.text?.trim();
      return text ? { ok: true, text } : { ok: false, retryNextModel: true };
    },
    18_000,
  );
}

/**
 * Provider-independent intelligent planner:
 * Runs deterministic hybrid intent extraction first, then executes the configured
 * Propose -> Probe -> Repair -> Compose harness across OpenRouter (frontier + `:free`
 * cascade), direct Anthropic Claude, Cloudflare Workers AI, and local Ollama models.
 */
export async function planEditCommand(
  commandText: string,
  metadataOrContext?: VideoMetadata | PlanContext,
  options?: { provider: "claude" } | { provider: "openrouter"; freeModel: "openrouter/free" | "nvidia/nemotron-3-ultra-550b-a55b:free" },
): Promise<CommandPlanResult> {
  const context: PlanContext =
    metadataOrContext && "durationSec" in metadataOrContext
      ? { metadata: metadataOrContext }
      : (metadataOrContext ?? {});

  const deterministic = planEditCommandDeterministically(commandText, context);
  if (deterministic.requiresTranscript) {
    return deterministic;
  }

  const mode = getPlannerMode();
  if (mode.activeProvider === "deterministic") {
    return deterministic;
  }

  const isTranscriptSemanticRequest =
    context.transcript?.status === "completed" &&
    /\b(um|uh|filler|pillar|compact|shorter|pause|silence|stutter|repeat|topic|section|part|content|important|smooth|cut|intro)\b/i.test(
      commandText,
    );

  // Invoke LLM cascade when clarification is needed, partial unsupported notes exist,
  // or a transcript-aware semantic/filler request benefits from LLM inspection.
  const shouldConsultLlm =
    deterministic.status === "clarification_needed" ||
    Boolean(deterministic.unsupportedNotes?.length) ||
    Boolean(deterministic.clarification) ||
    isTranscriptSemanticRequest;

  if (!shouldConsultLlm) {
    return deterministic;
  }

  const selectedAvailable = options?.provider === "claude" ? mode.claudeConfigured : options?.provider === "openrouter" ? mode.openrouterConfigured : false;
  const order = options?.provider ? (selectedAvailable ? [options.provider] : []) : getProviderCascadeOrder({
    claudeConfigured: mode.claudeConfigured,
    openrouterConfigured: Boolean(mode.openrouterConfigured),
    cloudflareConfigured: Boolean(mode.cloudflareConfigured),
    ollamaConfigured: mode.ollamaConfigured,
  });

  for (const provider of order) {
    const result =
      provider === "openrouter"
        ? await tryOpenRouterPlanner(commandText, context, deterministic, options?.provider === "openrouter" ? options.freeModel : undefined)
        : provider === "claude"
          ? await tryClaudePlanner(commandText, context, deterministic)
          : provider === "cloudflare"
            ? await tryCloudflareWorkersAiPlanner(commandText, context, deterministic)
            : await tryOllamaPlanner(commandText, context, deterministic);
    if (result) return result;
  }

  return deterministic;
}
