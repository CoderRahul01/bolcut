import assert from "node:assert/strict";
import test from "node:test";
import type { VideoMetadata, VideoTranscript } from "@bolcut/shared";
import {
  getPlannerMode,
  planEditCommand,
  planEditCommandDeterministically,
} from "./index.js";
import { findFillerWordCuts, findTopicCutCandidates } from "./transcript-analyzer.js";
import { resolvePauseCandidates } from "./pause-review.js";

const SAMPLE_META: VideoMetadata = {
  durationSec: 30,
  width: 1280,
  height: 720,
  fps: 30,
  videoCodec: "h264",
  audioCodec: "aac",
  hasAudio: true,
  bitrateBps: 500000,
  formatName: "mp4",
  sizeBytes: 100000,
};

test("pause review protects recognized speech and keeps excluded cuts independent", () => {
  const result = resolvePauseCandidates(
    [{ startMs: 1000, endMs: 3000 }],
    [{ startMs: 1800, endMs: 2200 }],
    [{ startMs: 1200, endMs: 1400 }],
    100,
  );
  assert.deepEqual(result.map(({startMs, endMs}) => [startMs, endMs]), [[1400, 1700], [2300, 2900]]);
});

test("transcript proposals preserve unselected speech between nearby cuts", () => {
  const transcript: VideoTranscript = {
    videoId: "test", status: "completed", language: "en", durationSec: 30,
    fullText: "um I uh. apples. keep this. apples.", error: null, createdAt: "", updatedAt: "",
    segments: [
      { start: 0, end: 0.35, text: "um I uh", words: [
        { word: "um", startMs: 0, endMs: 100 },
        { word: "I", startMs: 120, endMs: 180 },
        { word: "uh", startMs: 200, endMs: 350 },
      ] },
      { start: 1, end: 2, text: "apples" },
      { start: 2.1, end: 2.4, text: "keep this" },
      { start: 2.5, end: 3, text: "apples" },
    ],
  };
  assert.deepEqual(findFillerWordCuts(transcript, SAMPLE_META).map(c => [c.startMs, c.endMs]), [[0, 80], [220, 350]]);
  assert.deepEqual(findTopicCutCandidates(transcript, "remove apples", SAMPLE_META).map(c => [c.startMs, c.endMs]), [[1000, 2000], [2500, 3000]]);
});

test("detects elongated fillers at transcript boundaries without shaving isolated words", () => {
  const transcript: VideoTranscript = {
    videoId: "00000000-0000-0000-0000-000000000001", status: "completed",
    language: "en", durationSec: 30, fullText: "Ummmm hello uhhhh",
    segments: [
      { start: 0, end: 0.4, text: "Ummmm", words: [{ word: "Ummmm", startMs: 0, endMs: 400 }] },
      { start: 0.6, end: 1.6, text: "hello uhhhh", words: [
        { word: "hello", startMs: 600, endMs: 1000 },
        { word: "uhhmmm", startMs: 1200, endMs: 4500 },
      ] },
    ], error: null, createdAt: "", updatedAt: "",
  };
  const cuts = findFillerWordCuts(transcript, SAMPLE_META);
  assert.deepEqual(cuts.map(({ startMs, endMs }) => [startMs, endMs]), [[0, 400], [1200, 4500]]);
  assert.equal(cuts[1]?.confidence, "medium");
});

test("plans English, Hindi, and Hinglish commands into typed operations", () => {
  const cases: Array<{ cmd: string; expectedType: string; check?: (op: Record<string, unknown>) => void }> = [
    {
      cmd: "Remove the first five seconds.",
      expectedType: "trim_start",
      check: (op) => assert.equal(op.durationMs, 5000),
    },
    {
      cmd: "Starting ke 5 seconds hata do.",
      expectedType: "trim_start",
      check: (op) => assert.equal(op.durationMs, 5000),
    },
    {
      cmd: "शुरू के पांच सेकंड हटा दो",
      expectedType: "trim_start",
      check: (op) => assert.equal(op.durationMs, 5000),
    },
    {
      cmd: "Last ke 3 seconds cut karo.",
      expectedType: "trim_end",
      check: (op) => assert.equal(op.durationMs, 3000),
    },
    {
      cmd: "आखिरी के 3 सेकंड काट दो",
      expectedType: "trim_end",
      check: (op) => assert.equal(op.durationMs, 3000),
    },
    {
      cmd: "Remove from 10 seconds to 15 seconds.",
      expectedType: "cut_segment",
      check: (op) => {
        assert.equal(op.startMs, 10000);
        assert.equal(op.endMs, 15000);
      },
    },
    {
      cmd: "10 se 15 seconds cut karo",
      expectedType: "cut_segment",
      check: (op) => {
        assert.equal(op.startMs, 10000);
        assert.equal(op.endMs, 15000);
      },
    },
    {
      cmd: "Meri voice clear karo.",
      expectedType: "normalize_audio",
    },
    {
      cmd: "Background noise kam karo.",
      expectedType: "reduce_noise",
    },
    {
      cmd: "Remove unnecessary pauses.",
      expectedType: "remove_silence",
    },
    {
      cmd: "Make this an Instagram Reel.",
      expectedType: "set_aspect_ratio",
      check: (op) => assert.equal(op.aspectRatio, "9:16"),
    },
    {
      cmd: "Zoom 1.5x from 2 seconds to 6 seconds",
      expectedType: "zoom",
      check: (op) => {
        assert.equal(op.startMs, 2000);
        assert.equal(op.endMs, 6000);
        assert.equal(op.scale, 1.5);
      },
    },
    {
      cmd: "Undo the last edit.",
      expectedType: "undo",
    },
  ];

  for (const tc of cases) {
    const plan = planEditCommandDeterministically(tc.cmd, SAMPLE_META);
    assert.equal(plan.status, "planned", `Failed on command: ${tc.cmd} (${plan.clarification})`);
    assert.equal(plan.operations.length, 1);
    const op = plan.operations[0]!;
    assert.equal(op.type, tc.expectedType);
    if (tc.check) tc.check(op as unknown as Record<string, unknown>);
  }
});

test("plans compound instructions and clarifies ambiguous or out-of-range commands", () => {
  const compound = planEditCommandDeterministically(
    "Starting ke 2 seconds hata do aur background noise kam karo",
    SAMPLE_META,
  );
  assert.equal(compound.status, "planned");
  assert.equal(compound.operations.length, 2);
  assert.equal(compound.operations[0]?.type, "trim_start");
  assert.equal(compound.operations[1]?.type, "reduce_noise");

  const ambiguous = planEditCommandDeterministically("Make it cinematic and cool", SAMPLE_META);
  assert.equal(ambiguous.status, "clarification_needed");
  assert.ok(ambiguous.clarification);

  const missingZoomRange = planEditCommandDeterministically("Zoom in please", SAMPLE_META);
  assert.equal(missingZoomRange.status, "clarification_needed");

  const outOfRange = planEditCommandDeterministically("Remove the first 45 seconds", SAMPLE_META);
  assert.equal(outOfRange.status, "clarification_needed");
  assert.ok(outOfRange.clarification?.includes("30.00s"));
});

test("handles realistic Whisper multilingual Devanagari, Hinglish, filler, and hyphenated outputs", () => {
  const realisticCases: Array<{ cmd: string; expectedType: string; durationMs?: number }> = [
    {
      cmd: "Okay, remove the first 5-second please.",
      expectedType: "trim_start",
      durationMs: 5000,
    },
    {
      cmd: "स्टार्टिंग के 4 सेकंड्स हटा दो।",
      expectedType: "trim_start",
      durationMs: 4000,
    },
    {
      cmd: "लास्ट के 3 सेकंड कट करो।",
      expectedType: "trim_end",
      durationMs: 3000,
    },
    {
      cmd: "Cut 10-15 seconds from the clip",
      expectedType: "cut_segment",
    },
    {
      cmd: "10 से 15 सेकंड तक कट करो।",
      expectedType: "cut_segment",
    },
    {
      cmd: "मेरी वॉइस क्लियर करो।",
      expectedType: "normalize_audio",
    },
    {
      cmd: "बैकग्राउंड नॉइस कम करो।",
      expectedType: "reduce_noise",
    },
    {
      cmd: "इसे इंस्टाग्राम रील बना दो।",
      expectedType: "set_aspect_ratio",
    },
    {
      cmd: "अच्छा, अनडू कर दो।",
      expectedType: "undo",
    },
  ];

  for (const tc of realisticCases) {
    const plan = planEditCommandDeterministically(tc.cmd, SAMPLE_META);
    assert.equal(plan.status, "planned", `Failed on realistic Whisper text: ${tc.cmd} (${plan.clarification})`);
    assert.equal(plan.operations[0]?.type, tc.expectedType);
    if (tc.durationMs !== undefined && "durationMs" in plan.operations[0]!) {
      assert.equal(plan.operations[0].durationMs, tc.durationMs);
    }
  }
});

test("extracts actionable operations from long conversational intro prompts and handles compact/transcript intents", () => {
  const longMeta: VideoMetadata = { ...SAMPLE_META, durationSec: 240 };

  // Real user failure case 1: conversational intro + trim + clarity
  const conv1 = planEditCommandDeterministically(
    "Okay, what I want you to do is remove the first five seconds and make my voice clearer.",
    longMeta,
  );
  assert.equal(conv1.status, "planned");
  assert.equal(conv1.operations.length, 2);
  assert.equal(conv1.operations[0]?.type, "trim_start");
  assert.equal(conv1.operations[1]?.type, "normalize_audio");

  // Real user failure case 2: 4-minute video compact + pauses + fillers + voice clarity
  const fakeTranscript: VideoTranscript = {
    videoId: "00000000-0000-0000-0000-000000000001",
    status: "completed",
    language: "en",
    durationSec: 240,
    fullText: "Hello everyone my name is Rahul. Um welcome to this demo. Uh today we build BolCut.",
    segments: [
      {
        start: 0,
        end: 4.5,
        text: "Hello everyone my name is Rahul.",
        words: [
          { word: "Hello", startMs: 0, endMs: 400 },
          { word: "everyone", startMs: 450, endMs: 900 },
          { word: "my", startMs: 950, endMs: 1100 },
          { word: "name", startMs: 1150, endMs: 1500 },
          { word: "is", startMs: 1550, endMs: 1700 },
          { word: "Rahul", startMs: 1750, endMs: 2400 },
        ],
      },
      {
        start: 5,
        end: 10,
        text: "Um today we test BolCut. Uh let's start editing.",
        words: [
          { word: "Um", startMs: 5000, endMs: 5450 },
          { word: "today", startMs: 5600, endMs: 6200 },
          { word: "Uh", startMs: 7000, endMs: 7400 },
          { word: "start", startMs: 7600, endMs: 8100 },
        ],
      },
    ],
    error: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
  };

  const conv2 = planEditCommandDeterministically(
    "What you need to do is, this is a four-minute video. Make it shorter and more compact, remove unnecessary pauses and filler words, and make my voice clearer.",
    {
      metadata: longMeta,
      transcript: fakeTranscript,
      estimatedSilenceSavingsSec: 25,
    },
  );
  assert.equal(conv2.status, "proposal");
  assert.ok(conv2.operations.some((o) => o.type === "remove_silence"));
  assert.ok(conv2.operations.some((o) => o.type === "normalize_audio"));
  assert.ok(conv2.operations.some((o) => o.type === "cut_segment"));
  assert.ok((conv2.proposedCuts?.length ?? 0) >= 2);
  assert.ok((conv2.estimatedDurationSec ?? 240) < 240);

  // Transcript topic cut: intro removal
  const introPlan = planEditCommandDeterministically(
    "Jahan maine introduction diya hai, woh part hata do.",
    { metadata: longMeta, transcript: fakeTranscript },
  );
  assert.equal(introPlan.status, "proposal");
  assert.equal(introPlan.proposedCuts?.[0]?.startMs, 0);
  assert.equal(introPlan.proposedCuts?.[0]?.endMs, 4500);

  // Self-correction
  const corrected = planEditCommandDeterministically(
    "Remove the first 5 seconds, sorry make it 3 seconds",
    longMeta,
  );
  assert.equal(corrected.status, "planned");
  assert.equal(corrected.operations.length, 1);
  assert.deepEqual(corrected.operations[0], { type: "trim_start", durationMs: 3000 });

  // Mixed supported + unsupported communicates unsupported part cleanly
  const mixed = planEditCommandDeterministically(
    "Remove first 2 seconds and add background music",
    longMeta,
  );
  assert.equal(mixed.status, "proposal");
  assert.equal(mixed.operations.length, 1);
  assert.ok((mixed.unsupportedNotes?.length ?? 0) === 1);

  // Plural "silences" + "enhance the audio" maps cleanly with zero spurious clarification
  const silencesPlan = planEditCommandDeterministically(
    "Can you remove silences and filler words, make this video shorter and compact, and enhance the audio?",
    {
      metadata: longMeta,
      transcript: fakeTranscript,
      estimatedSilenceSavingsSec: 18,
    },
  );
  assert.equal(silencesPlan.status, "proposal");
  assert.equal(silencesPlan.clarification, undefined);
  assert.ok(silencesPlan.operations.some((o) => o.type === "remove_silence"));
  assert.ok(silencesPlan.operations.some((o) => o.type === "reduce_noise"));
  assert.ok(silencesPlan.operations.some((o) => o.type === "normalize_audio"));
  assert.ok(silencesPlan.operations.some((o) => o.type === "cut_segment"));

  // Whisper misrecognition ("pillar words") & comma split ("Remove first, two seconds")
  const pillarPlan = planEditCommandDeterministically(
    "Remove first, two seconds and remove unnecessary pauses and pillar words without removing the important content.",
    {
      metadata: longMeta,
      transcript: fakeTranscript,
      estimatedSilenceSavingsSec: 12,
    },
  );
  assert.equal(pillarPlan.status, "proposal");
  assert.equal(pillarPlan.clarification, undefined);
  assert.ok(pillarPlan.operations.some((o) => o.type === "trim_start" && o.durationMs === 2000));
  assert.ok(pillarPlan.operations.some((o) => o.type === "remove_silence"));
  assert.ok(pillarPlan.operations.some((o) => o.type === "cut_segment"));
});

test("OpenRouter Harness cascades past 402/429 into free tier, repairs invalid JSON, and composes high-confidence filler cuts", async () => {
  const prevEnv = {
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    OPENROUTER_MODELS: process.env.OPENROUTER_MODELS,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    PUBLIC_DEMO_MODE: process.env.PUBLIC_DEMO_MODE,
  };
  const prevFetch = globalThis.fetch;

  const calls: Array<{ model: string; turnCount: number }> = [];
  process.env.OPENROUTER_API_KEY = "or-test-key";
  process.env.OPENROUTER_MODELS =
    "anthropic/claude-haiku-4.5,meta-llama/llama-3.3-70b-instruct:free";
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.PUBLIC_DEMO_MODE;

  globalThis.fetch = (async (_url: string | URL | Request, init?: RequestInit) => {
    const body = JSON.parse(String(init?.body ?? "{}")) as {
      model: string;
      messages: Array<{ role: string; content: string }>;
    };
    calls.push({ model: body.model, turnCount: body.messages.length });

    // Model 1 returns HTTP 402 (credits empty) -> must cascade seamlessly to free model
    if (body.model === "anthropic/claude-haiku-4.5") {
      return new Response(JSON.stringify({ error: "insufficient credits" }), {
        status: 402,
        headers: { "content-type": "application/json" },
      });
    }

    // Free model Attempt 1 returns malformed truncated JSON -> triggers Probe diagnostic + Repair turn
    if (body.messages.length === 2) {
      return new Response(
        JSON.stringify({
          choices: [{ message: { content: "{\"status\":\"proposal\",\"operations\":[" } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }

    // Free model Repair turn emits valid JSON covering only one filler (Uh),
    // leaving deterministic Compose step to merge the missed high-confidence "Um" cut
    return new Response(
      JSON.stringify({
        choices: [
          {
            message: {
              content: JSON.stringify({
                status: "proposal",
                operations: [
                  { type: "cut_segment", startMs: 7000, endMs: 7400 },
                  { type: "remove_silence", silenceThresholdDb: -35, minSilenceMs: 450, paddingMs: 100 },
                ],
                explanation: "Trim filler words and pauses cleanly.",
              }),
            },
          },
        ],
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    );
  }) as typeof fetch;

  try {
    const mode = getPlannerMode();
    assert.equal(mode.activeProvider, "openrouter");
    assert.equal(mode.openrouterConfigured, true);

    const transcript: VideoTranscript = {
      videoId: "00000000-0000-0000-0000-000000000002",
      status: "completed",
      language: "en",
      durationSec: 20,
      fullText: "Um welcome today uh let us build.",
      segments: [
        {
          start: 0,
          end: 10,
          text: "Um welcome today uh let us build.",
          words: [
            { word: "Um", startMs: 5000, endMs: 5450 },
            { word: "welcome", startMs: 5700, endMs: 6200 },
            { word: "today", startMs: 6300, endMs: 6700 },
            { word: "uh", startMs: 7000, endMs: 7400 },
            { word: "build", startMs: 7600, endMs: 8100 },
          ],
        },
      ],
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const plan = await planEditCommand(
      "Cut out filler words and pauses cleanly.",
      { metadata: { ...SAMPLE_META, durationSec: 20 }, transcript },
    );
    assert.equal(plan.provider, "openrouter");
    assert.equal(plan.modelUsed, "meta-llama/llama-3.3-70b-instruct:free");
    assert.equal(plan.status, "proposal");
    // Both model cut (7000-7400) AND Compose-merged high-confidence cut (5000-5450) exist!
    assert.ok(plan.operations.some((o) => o.type === "cut_segment" && o.startMs === 5000));
    assert.ok(plan.operations.some((o) => o.type === "cut_segment" && o.startMs === 7000));
    assert.ok(plan.operations.some((o) => o.type === "remove_silence"));
    assert.equal(calls.length, 3);
  } finally {
    globalThis.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("Cloudflare Workers AI Edge Gateway integrates into Propose-Probe-Compose Harness cleanly", async () => {
  const prevEnv = {
    CF_WORKERS_AI_URL: process.env.CF_WORKERS_AI_URL,
    CF_EDGE_AI_SECRET: process.env.CF_EDGE_AI_SECRET,
    ANTHROPIC_API_KEY: process.env.ANTHROPIC_API_KEY,
    OPENROUTER_API_KEY: process.env.OPENROUTER_API_KEY,
    PUBLIC_DEMO_MODE: process.env.PUBLIC_DEMO_MODE,
  };
  const prevFetch = globalThis.fetch;

  process.env.CF_WORKERS_AI_URL = "https://bolcut.unideploy.in/__edge-ai/plan";
  process.env.CF_EDGE_AI_SECRET = "test-cf-secret";
  delete process.env.ANTHROPIC_API_KEY;
  delete process.env.OPENROUTER_API_KEY;
  delete process.env.PUBLIC_DEMO_MODE;

  globalThis.fetch = (async () =>
    new Response(
      JSON.stringify({
        ok: true,
        model: "@cf/meta/llama-3.3-70b-instruct-fp8-fast",
        text: JSON.stringify({
          status: "proposal",
          operations: [
            { type: "cut_segment", startMs: 1200, endMs: 1450 },
            { type: "remove_silence", silenceThresholdDb: -35, minSilenceMs: 450, paddingMs: 100 },
          ],
          explanation: "Removed spoken filler and dead air via Cloudflare Workers AI.",
        }),
      }),
      { status: 200, headers: { "content-type": "application/json" } },
    )) as typeof fetch;

  try {
    const mode = getPlannerMode();
    assert.equal(mode.activeProvider, "cloudflare");
    assert.equal(mode.cloudflareConfigured, true);

    const transcript: VideoTranscript = {
      videoId: "00000000-0000-0000-0000-000000000003",
      status: "completed",
      language: "en",
      durationSec: 15,
      fullText: "Hello uh test",
      segments: [
        {
          start: 0,
          end: 4,
          text: "Hello uh test",
          words: [
            { word: "Hello", startMs: 200, endMs: 600 },
            { word: "uh", startMs: 1200, endMs: 1450 },
            { word: "test", startMs: 1900, endMs: 2400 },
          ],
        },
      ],
      error: null,
      createdAt: new Date().toISOString(),
      updatedAt: new Date().toISOString(),
    };

    const plan = await planEditCommand("Remove pauses and filler words", {
      metadata: { ...SAMPLE_META, durationSec: 15 },
      transcript,
    });
    assert.equal(plan.provider, "cloudflare");
    assert.equal(plan.modelUsed, "@cf/meta/llama-3.3-70b-instruct-fp8-fast");
    assert.ok(plan.operations.some((o) => o.type === "cut_segment" && o.startMs === 1200));
    assert.ok(plan.operations.some((o) => o.type === "remove_silence"));
  } finally {
    globalThis.fetch = prevFetch;
    for (const [k, v] of Object.entries(prevEnv)) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});


test("real-style filler candidates preserve neighbouring words and flag uncertainty", () => {
  const transcript: VideoTranscript = {
    videoId: "test", status: "completed", language: "en", durationSec: 30,
    fullText: "X or uh LinkedIn matlab", error: null, createdAt: "", updatedAt: "",
    segments: [{ start: 20, end: 24, text: "X or uh LinkedIn matlab", words: [
      { word: "or,", startMs: 20850, endMs: 21250, probability: 0.789 },
      { word: "uh,", startMs: 21610, endMs: 22290, probability: 0.986 },
      { word: "LinkedIn.", startMs: 22690, endMs: 22850, probability: 0.83 },
      { word: "matlab", startMs: 23000, endMs: 23300, probability: 0.99 },
      { word: "uh", startMs: 23500, endMs: 23800, probability: 0.51 },
    ] }],
  };
  const cuts = findFillerWordCuts(transcript, SAMPLE_META);
  assert.deepEqual(cuts.map(c => [c.startMs, c.endMs, c.confidence]), [[21610, 22290, "high"], [23000, 23300, "medium"], [23500, 23800, "medium"]]);
  const plan = planEditCommandDeterministically("Remove unnecessary pauses and filler words", { metadata: SAMPLE_META, transcript });
  assert.ok(plan.operations.some(op => op.type === "remove_silence"));
  assert.ok(plan.operations.some(op => op.type === "cut_segment" && op.startMs === 21610 && op.endMs === 22290));
  assert.equal(plan.status, "proposal");
});
