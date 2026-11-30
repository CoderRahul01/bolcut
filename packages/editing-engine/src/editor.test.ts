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
