#!/usr/bin/env node
/**
 * BolCut Harness^2-Inspired Offline Evaluation Suite
 *
 * Evaluates prompt templates, Propose -> Probe -> Repair -> Compose cascades,
 * and verbatim disfluency recall across deterministic, Anthropic Claude,
 * OpenRouter (frontier + `:free` cascade), and Ollama planners.
 *
 * Usage:
 *   pnpm --filter @bolcut/editing-engine build && node scripts/harness_eval.mjs
 */

import { getPlannerMode, planEditCommand } from "../packages/editing-engine/dist/index.js";

const SAMPLE_META = {
  durationSec: 60,
  width: 1280,
  height: 720,
  fps: 30,
  videoCodec: "h264",
  audioCodec: "aac",
  hasAudio: true,
  bitrateBps: 500000,
  formatName: "mp4",
  sizeBytes: 5_000_000,
};

const SAMPLE_TRANSCRIPT = {
  videoId: "00000000-0000-0000-0000-000000000099",
  status: "completed",
  language: "en",
  durationSec: 60,
  fullText:
    "Hey guys, uhh today we are building BolCut. Um first let us remove unnecessary pauses, uh like really tighten it.",
  segments: [
    {
      start: 0.2,
      end: 6.5,
      text: "Hey guys, uhh today we are building BolCut.",
      words: [
        { word: "Hey", startMs: 200, endMs: 450 },
        { word: "guys,", startMs: 480, endMs: 850 },
        { word: "uhh", startMs: 1170, endMs: 1430 },
        { word: "today", startMs: 1700, endMs: 2100 },
        { word: "we", startMs: 2150, endMs: 2300 },
        { word: "are", startMs: 2350, endMs: 2500 },
        { word: "building", startMs: 2550, endMs: 3000 },
        { word: "BolCut.", startMs: 3050, endMs: 3600 },
      ],
    },
    {
      start: 8.5,
      end: 14.0,
      text: "Um first let us test filler removal.",
      words: [
        { word: "Um", startMs: 9420, endMs: 9900 },
        { word: "first", startMs: 10200, endMs: 10600 },
        { word: "let", startMs: 10650, endMs: 10850 },
        { word: "us", startMs: 10900, endMs: 11100 },
        { word: "test", startMs: 11150, endMs: 11500 },
      ],
    },
  ],
  error: null,
  createdAt: new Date().toISOString(),
  updatedAt: new Date().toISOString(),
};

const EVAL_CASES = [
  {
    name: "Whisper typo ('pillar words') + comma split + filler recall",
    command:
      "Remove first, two seconds and cut unnecessary pauses and pillar words without removing important content.",
    assert(plan) {
      return (
        plan.status === "proposal" &&
        !plan.clarification &&
        plan.operations.some((o) => o.type === "trim_start" && o.durationMs === 2000) &&
        plan.operations.some((o) => o.type === "remove_silence") &&
        plan.operations.some((o) => o.type === "cut_segment" && o.startMs >= 9400 && o.endMs <= 10000)
      );
    },
  },
  {
    name: "Direct filler & silence compacting (verbatim 'um'/'uhh' detection)",
    command: "Cut out ums, uhs, filler words, and long pauses, and enhance my audio.",
    assert(plan) {
      const coversUhh = plan.operations.some(
        (o) => o.type === "cut_segment" && o.startMs <= 1220 && o.endMs >= 1400 && o.startMs >= 900 && o.endMs <= 1650,
      );
      const coversUm = plan.operations.some(
        (o) => o.type === "cut_segment" && o.startMs <= 9450 && o.endMs >= 9850 && o.startMs >= 9000 && o.endMs <= 10150,
      );
      return (
        plan.status === "proposal" &&
        coversUhh &&
        coversUm &&
        plan.operations.some((o) => o.type === "remove_silence") &&
        plan.operations.some((o) => o.type === "normalize_audio")
      );
    },
  },
  {
    name: "Hinglish + Reel reframe",
    command: "Starting ke 5 seconds hata do aur isko Instagram Reel bana do",
    assert(plan) {
      return (
        plan.status === "planned" &&
        plan.operations.some((o) => o.type === "trim_start" && o.durationMs === 5000) &&
        plan.operations.some(
          (o) => o.type === "set_aspect_ratio" && o.aspectRatio === "9:16",
        )
      );
    },
  },
  {
    name: "Mixed supported + unsupported guardrails",
    command: "Remove first 3 seconds and add background music",
    assert(plan) {
      return (
        (plan.status === "proposal" || plan.status === "planned") &&
        plan.operations.some((o) => o.type === "trim_start" && o.durationMs === 3000) &&
        (plan.unsupportedNotes?.length ?? 0) >= 1
      );
    },
  },
];

async function main() {
  const mode = getPlannerMode();
  console.log("BolCut Harness^2 Eval Mode:", JSON.stringify(mode));

  let passed = 0;
  for (const tc of EVAL_CASES) {
    const t0 = Date.now();
    const plan = await planEditCommand(tc.command, {
      metadata: SAMPLE_META,
      transcript: SAMPLE_TRANSCRIPT,
      estimatedSilenceSavingsSec: 4.2,
    });
    const elapsedMs = Date.now() - t0;
    const ok = tc.assert(plan);
    if (ok) passed += 1;
    console.log(
      `[${ok ? "PASS" : "FAIL"}] ${tc.name} | provider=${plan.provider}${plan.modelUsed ? `(${plan.modelUsed})` : ""} | ops=${plan.operations.length} | ${elapsedMs}ms`,
    );
    if (!ok) {
      console.log("  Plan:", JSON.stringify(plan, null, 2));
    }
  }

  console.log(`\nScore: ${passed}/${EVAL_CASES.length} passed`);
  if (passed !== EVAL_CASES.length) {
    process.exitCode = 1;
  }
}

await main();
