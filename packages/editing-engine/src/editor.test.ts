import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import {
  applyEditOperations,
  EditValidationError,
  exportProjectMp4,
  probeVideo,
  mapOutputToSourceMs,
  mapSourceMsToOutputMs,
} from "./index.js";

const execFileAsync = promisify(execFile);

async function sha256(filePath: string): Promise<string> {
  const buf = await readFile(filePath);
  return createHash("sha256").update(buf).digest("hex");
}

test("FFmpeg engine executes trim, middle cut, audio ops, zoom, aspect ratio, silence removal, and export while preserving original", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bolcut-engine-test-"));
  const tmpWork = path.join(dir, "tmp");
  const { mkdir } = await import("node:fs/promises");
  await mkdir(tmpWork, { recursive: true });

  try {
    // Fixture 1: 6s video with audio (0-2s tone, 2-4s silence, 4-6s tone)
    const srcAv = path.join(dir, "source-av.mp4");
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=6:size=640x360:rate=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=2",
      "-f",
      "lavfi",
      "-i",
      "anullsrc=r=44100:cl=mono:d=2",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=550:duration=2",
      "-filter_complex",
      "[1:a][2:a][3:a]concat=n=3:v=0:a=1[aout]",
      "-map",
      "0:v",
      "-map",
      "[aout]",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      srcAv,
    ]);

    const originalHash = await sha256(srcAv);
    const srcMeta = await probeVideo(srcAv);
    assert.ok(srcMeta.durationSec >= 5.8);
    assert.equal(srcMeta.hasAudio, true);

    // 1. Trim start 1s + trim end 1s -> ~4s
    const trimmedOut = path.join(dir, "trimmed.mp4");
    const trimRes = await applyEditOperations({
      inputPath: srcAv,
      outputPath: trimmedOut,
      tmpDir: tmpWork,
      inputMetadata: srcMeta,
      operations: [
        { type: "trim_start", durationMs: 1000 },
        { type: "trim_end", durationMs: 1000 },
      ],
    });
    assert.ok(
      trimRes.metadata.durationSec >= 3.7 && trimRes.metadata.durationSec <= 4.3,
      `Unexpected trimmed duration: ${trimRes.metadata.durationSec}`,
    );
    assert.equal(trimRes.timelineMap.length, 1);

    // 2. Middle segment cut (1s to 3s on 6s clip -> ~4s) preserves A/V
    const cutOut = path.join(dir, "cut.mp4");
    const cutRes = await applyEditOperations({
      inputPath: srcAv,
      outputPath: cutOut,
      tmpDir: tmpWork,
      inputMetadata: srcMeta,
      operations: [{ type: "cut_segment", startMs: 1000, endMs: 3000 }],
    });
    assert.ok(cutRes.metadata.durationSec >= 3.7 && cutRes.metadata.durationSec <= 4.3);
    assert.equal(cutRes.metadata.hasAudio, true);
    assert.equal(cutRes.timelineMap.length, 2);

    // 2b. Batch multi-cut (e.g. multiple filler cuts) + audio clarity in a single FFmpeg pass
    const batchOut = path.join(dir, "batch-cuts.mp4");
    const batchRes = await applyEditOperations({
      inputPath: srcAv,
      outputPath: batchOut,
      tmpDir: tmpWork,
      inputMetadata: srcMeta,
      operations: [
        { type: "cut_segment", startMs: 500, endMs: 1200 },
        { type: "cut_segment", startMs: 4200, endMs: 4900 },
        { type: "normalize_audio", targetLufs: -16 },
      ],
    });
    assert.ok(
      batchRes.metadata.durationSec >= 4.2 && batchRes.metadata.durationSec <= 4.9,
      `Unexpected batch cut duration: ${batchRes.metadata.durationSec}`,
    );
    assert.equal(batchRes.timelineMap.length, 3);

    // A short approved cut must remain absent from the rendered timeline.
    const shortCut = await applyEditOperations({
      inputPath: srcAv, outputPath: path.join(dir, "short-cut.mp4"), tmpDir: tmpWork,
      inputMetadata: srcMeta,
      operations: [{ type: "cut_segment", startMs: 1000, endMs: 1100 }, { type: "cut_segment", startMs: 2000, endMs: 2200 }],
    });
    assert.equal(shortCut.timelineMap.length, 3);
    assert.equal(shortCut.timelineMap[0]?.sourceEndMs, 1000);
    assert.equal(shortCut.timelineMap[1]?.sourceStartMs, 1100);

    // A tiny kept span may contain a word; never discard it silently.
    await assert.rejects(() => applyEditOperations({
      inputPath: srcAv, outputPath: path.join(dir, "short-kept.mp4"), tmpDir: tmpWork,
      inputMetadata: srcMeta,
      operations: [{ type: "cut_segment", startMs: 1000, endMs: 2000 }, { type: "cut_segment", startMs: 2050, endMs: 3000 }],
    }), (error: unknown) => error instanceof EditValidationError && error.code === "KEPT_SEGMENT_TOO_SHORT");

    // 3. Remove silence detects the 2s middle silent gap and shortens output
    const noSilenceOut = path.join(dir, "nosilence.mp4");
    const silenceRes = await applyEditOperations({
      inputPath: srcAv,
      outputPath: noSilenceOut,
      tmpDir: tmpWork,
      inputMetadata: srcMeta,
      operations: [
        {
          type: "remove_silence",
          silenceThresholdDb: -35,
          minSilenceMs: 600,
          paddingMs: 100,
        },
      ],
    });
    assert.ok(
      silenceRes.metadata.durationSec < 5.0,
      `Expected silence removal to shorten 6s clip, got ${silenceRes.metadata.durationSec}`,
    );

    // The animated zoom must retain the whole timeline and its audio.
    const animatedOut = path.join(dir, "animated.mp4");
    const animated = await applyEditOperations({
      inputPath: srcAv,
      outputPath: animatedOut,
      tmpDir: tmpWork,
      inputMetadata: srcMeta,
      operations: [{ type: "zoom", startMs: 1000, endMs: 3000, scale: 1.4, animation: "smooth" }],
    });
    assert.equal(animated.metadata.hasAudio, true);
    assert.ok(Math.abs(animated.metadata.durationSec - srcMeta.durationSec) < 0.12);
    assert.deepEqual(animated.timelineMap, [{ sourceStartMs: 0, sourceEndMs: 6000, outputStartMs: 0, outputEndMs: 6000 }]);

    // 4. Audio normalize + reduce noise + zoom + set_aspect_ratio (9:16)
    const stylizedOut = path.join(dir, "reel.mp4");
    const styleRes = await applyEditOperations({
      inputPath: srcAv,
      outputPath: stylizedOut,
      tmpDir: tmpWork,
      inputMetadata: srcMeta,
      operations: [
        { type: "normalize_audio", targetLufs: -16 },
        { type: "reduce_noise", strength: "medium" },
        { type: "zoom", startMs: 1000, endMs: 2500, scale: 1.4 },
        { type: "set_aspect_ratio", aspectRatio: "9:16", framing: "crop" },
      ],
    });
    assert.equal(styleRes.metadata.width, 720);
    assert.equal(styleRes.metadata.height, 1280);
    assert.equal(styleRes.metadata.hasAudio, true);

    // 5. Export MP4
    const exportedOut = path.join(dir, "export.mp4");
    const exportMeta = await exportProjectMp4({
      inputPath: stylizedOut,
      outputPath: exportedOut,
      tmpDir: tmpWork,
      metadata: styleRes.metadata,
    });
    assert.equal(exportMeta.width, 720);
    assert.equal(exportMeta.height, 1280);

    // 6. Invalid timestamp rejected
    await assert.rejects(
      () =>
        applyEditOperations({
          inputPath: srcAv,
          outputPath: path.join(dir, "invalid.mp4"),
          tmpDir: tmpWork,
          inputMetadata: srcMeta,
          operations: [{ type: "cut_segment", startMs: 4000, endMs: 20000 }],
        }),
      (err: unknown) => err instanceof EditValidationError,
    );

    // 7. Video without audio handled gracefully for video ops, rejected for audio ops
    const srcNoAudio = path.join(dir, "no-audio.mp4");
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=3:size=320x240:rate=24",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-an",
      srcNoAudio,
    ]);
    const noAudioMeta = await probeVideo(srcNoAudio);
    assert.equal(noAudioMeta.hasAudio, false);

    const noAudioSquare = path.join(dir, "no-audio-square.mp4");
    const noAudioRes = await applyEditOperations({
      inputPath: srcNoAudio,
      outputPath: noAudioSquare,
      tmpDir: tmpWork,
      inputMetadata: noAudioMeta,
      operations: [
        { type: "trim_start", durationMs: 500 },
        { type: "set_aspect_ratio", aspectRatio: "1:1", framing: "pad" },
      ],
    });
    assert.equal(noAudioRes.metadata.width, 720);
    assert.equal(noAudioRes.metadata.height, 720);
    assert.equal(noAudioRes.metadata.hasAudio, false);

    await assert.rejects(
      () =>
        applyEditOperations({
          inputPath: srcNoAudio,
          outputPath: path.join(dir, "nope.mp4"),
          tmpDir: tmpWork,
          inputMetadata: noAudioMeta,
          operations: [{ type: "normalize_audio", targetLufs: -16 }],
        }),
      (err: unknown) => err instanceof EditValidationError && err.code === "NO_AUDIO_TRACK",
    );

    // 8. Real FFmpeg -progress reporting + original-source full-resolution export replay
    const progressEvents: number[] = [];
    const replayExportOut = path.join(dir, "export-replay.mp4");
    const replayMeta = await exportProjectMp4({
      inputPath: cutOut,
      outputPath: replayExportOut,
      tmpDir: tmpWork,
      metadata: cutRes.metadata,
      originalInputPath: srcAv,
      originalMetadata: srcMeta,
      revisionsOperations: [
        [{ type: "cut_segment", startMs: 1000, endMs: 3000 }],
        [{ type: "normalize_audio", targetLufs: -16 }],
      ],
      onProgress: (pct) => {
        progressEvents.push(pct);
      },
    });
    assert.ok(replayMeta.durationSec >= 3.7 && replayMeta.durationSec <= 4.3);
    assert.equal(replayMeta.width, srcMeta.width);
    assert.equal(replayMeta.height, srcMeta.height);
    assert.ok(progressEvents.length >= 2);
    assert.equal(progressEvents[progressEvents.length - 1], 100);

    // 9. AbortSignal cancels FFmpeg safely without corrupting original
    const ac = new AbortController();
    ac.abort();
    await assert.rejects(
      () =>
        applyEditOperations({
          inputPath: srcAv,
          outputPath: path.join(dir, "aborted.mp4"),
          tmpDir: tmpWork,
          inputMetadata: srcMeta,
          operations: [{ type: "trim_start", durationMs: 500 }],
          signal: ac.signal,
        }),
    );

    // Original file hash must remain identical
    assert.equal(await sha256(srcAv), originalHash);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("captioned export burns a timed cue into real frames without changing the source", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bolcut caption's test-"));
  try {
    const source = path.join(dir, "source.mp4");
    const output = path.join(dir, "captioned.mp4");
    await execFileAsync("ffmpeg", ["-y", "-f", "lavfi", "-i", "color=c=black:s=640x360:r=24:d=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", source]);
    const before = await sha256(source);
    const result = await exportProjectMp4({ inputPath: source, outputPath: output, tmpDir: dir, metadata: await probeVideo(source), captionSrt: "1\n00:00:00,500 --> 00:00:02,000\nHello BolCut\n" });
    assert.equal(result.hasAudio, false);
    const frameHash = async (time: string) => (await execFileAsync("ffmpeg", ["-v", "error", "-ss", time, "-i", output, "-frames:v", "1", "-f", "md5", "-"])).stdout;
    assert.notEqual(await frameHash("0.1"), await frameHash("1.0"), "a caption must visibly change the timed frame");
    assert.equal(await sha256(source), before);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("hard cuts soften audio joins without moving the timeline", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bolcut-cut-audio-"));
  try {
    const input = path.join(dir, "source.mp4");
    const output = path.join(dir, "cut.mp4");
    await execFileAsync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=duration=3:size=160x120:rate=30", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=3", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", input]);
    const meta = await probeVideo(input);
    const result = await applyEditOperations({ inputPath: input, outputPath: output, tmpDir: dir, inputMetadata: meta, operations: [{ type: "cut_segment", startMs: 1000, endMs: 2000 }] });
    assert.deepEqual(result.timelineMap.map(({ sourceStartMs, sourceEndMs }) => [sourceStartMs, sourceEndMs]), [[0, 1000], [2000, 3000]]);
    assert.ok(Math.abs(result.metadata.durationSec - 2) < 0.08);
    const pcm = path.join(dir, "audio.f32");
    await execFileAsync("ffmpeg", ["-y", "-i", output, "-vn", "-ac", "1", "-ar", "48000", "-f", "f32le", pcm]);
    const data = await readFile(pcm);
    const rms = (from: number, to: number) => {
      let power = 0, count = 0;
      for (let i = Math.round(from * 48000); i < Math.round(to * 48000); i++) { const sample = data.readFloatLE(i * 4); power += sample * sample; count++; }
      return Math.sqrt(power / count);
    };
    assert.ok(rms(0.998, 1.002) < rms(0.970, 0.980) * 0.75, "audio should fade at the join");
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});


test("timeline mapping uses the incoming shot at a cut boundary", () => {
  const map = [
    { sourceStartMs: 0, sourceEndMs: 1000, outputStartMs: 0, outputEndMs: 1000 },
    { sourceStartMs: 2000, sourceEndMs: 3000, outputStartMs: 1000, outputEndMs: 2000 },
  ];
  assert.equal(mapOutputToSourceMs(map, 999), 999);
  assert.equal(mapOutputToSourceMs(map, 1000), 2000);
  assert.equal(mapOutputToSourceMs(map, 2000), 3000);
  assert.equal(mapOutputToSourceMs(map, 2001), null);
  assert.equal(mapSourceMsToOutputMs(map, 999), 999);
  assert.equal(mapSourceMsToOutputMs(map, 1000), null);
  assert.equal(mapSourceMsToOutputMs(map, 2000), 1000);
  assert.equal(mapSourceMsToOutputMs(map, 3000), 2000);
});
