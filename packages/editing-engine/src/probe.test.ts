import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { checkBinary, MediaValidationError, parseFrameRate, probeVideo } from "./index.js";

const execFileAsync = promisify(execFile);

test("parseFrameRate parses rational and decimal frame rates safely", () => {
  assert.equal(parseFrameRate("30/1"), 30);
  assert.equal(parseFrameRate("30000/1001"), 29.97);
  assert.equal(parseFrameRate("24"), 24);
  assert.equal(parseFrameRate("0/0"), null);
  assert.equal(parseFrameRate(undefined), null);
});

test("checkBinary reports availability for ffmpeg and ffprobe", async () => {
  const ffmpeg = await checkBinary("ffmpeg");
  const ffprobe = await checkBinary("ffprobe");
  assert.equal(ffmpeg.available, true);
  assert.equal(ffprobe.available, true);
  assert.ok(ffmpeg.version);
  assert.ok(ffprobe.version);
});

test("probeVideo extracts metadata from a real video and rejects invalid files", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "bolcut-probe-test-"));
  try {
    const sampleMp4 = path.join(dir, "sample.mp4");
    await execFileAsync("ffmpeg", [
      "-y",
      "-f",
      "lavfi",
      "-i",
      "testsrc=duration=1.5:size=320x240:rate=24",
      "-f",
      "lavfi",
      "-i",
      "sine=frequency=440:duration=1.5",
      "-c:v",
      "libx264",
      "-pix_fmt",
      "yuv420p",
      "-c:a",
      "aac",
      "-shortest",
      sampleMp4,
    ]);

    const meta = await probeVideo(sampleMp4);
    assert.equal(meta.width, 320);
    assert.equal(meta.height, 240);
    assert.equal(meta.hasAudio, true);
    assert.ok(meta.durationSec >= 1.4 && meta.durationSec <= 1.7);
    assert.equal(meta.fps, 24);
    assert.ok(meta.sizeBytes > 0);

    const bogusFile = path.join(dir, "bogus.mp4");
    await writeFile(bogusFile, "not a real video file");
    await assert.rejects(
      () => probeVideo(bogusFile),
      (err: unknown) => err instanceof MediaValidationError,
    );
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});
