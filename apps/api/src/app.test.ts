import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";
import { parseByteRange } from "./routes/videos.js";

const execFileAsync = promisify(execFile);

async function createSampleVideo(filePath: string): Promise<Buffer> {
  await execFileAsync("ffmpeg", [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=duration=1.2:size=320x240:rate=24",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=1.2",
    "-c:v",
    "libx264",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    filePath,
  ]);
  return readFile(filePath);
}

test("parseByteRange parses valid and invalid byte ranges", () => {
  assert.deepEqual(parseByteRange("bytes=0-99", 500), { start: 0, end: 99 });
  assert.deepEqual(parseByteRange("bytes=100-", 500), { start: 100, end: 499 });
  assert.deepEqual(parseByteRange("bytes=-50", 500), { start: 450, end: 499 });
  assert.deepEqual(parseByteRange("bytes=0-9999", 500), { start: 0, end: 499 });
  assert.equal(parseByteRange("bytes=500-510", 500), null);
  assert.equal(parseByteRange("bytes=200-100", 500), null);
  assert.equal(parseByteRange("items=0-10", 500), null);
});

test("health endpoint, video upload, validation, persistence, and range streaming", async () => {
  const workDir = await mkdtemp(path.join(tmpdir(), "bolcut-api-test-"));
  const dataDir = path.join(workDir, "data");
  const samplePath = path.join(workDir, "sample.mp4");

  try {
    const sampleBytes = await createSampleVideo(samplePath);
    const config = loadConfig({
      dataDir,
      speechServiceUrl: "http://127.0.0.1:59999",
    });

    const ctx1 = await buildApp(config, { logger: false });
    await ctx1.app.listen({ port: 0, host: "127.0.0.1" });
    const address = ctx1.app.server.address();
    assert.ok(address && typeof address === "object");
    const baseUrl = `http://127.0.0.1:${address.port}`;

    // 1. Health endpoint confirms FFmpeg & FFprobe
    const healthRes = await fetch(`${baseUrl}/health`);
    assert.equal(healthRes.status, 200);
    const healthJson = (await healthRes.json()) as {
      status: string;
      ffmpeg: { available: boolean };
      ffprobe: { available: boolean };
      storage: { ok: boolean };
      database: { ok: boolean };
    };
    assert.equal(healthJson.status, "ok");
    assert.equal(healthJson.ffmpeg.available, true);
    assert.equal(healthJson.ffprobe.available, true);
    assert.equal(healthJson.storage.ok, true);
    assert.equal(healthJson.database.ok, true);

    // 2. Reject unsupported extension
    const badExtForm = new FormData();
    badExtForm.append("file", new Blob(["hello"], { type: "text/plain" }), "notes.txt");
    const badExtRes = await fetch(`${baseUrl}/api/videos`, {
      method: "POST",
      body: badExtForm,
    });
    assert.equal(badExtRes.status, 400);
    const badExtJson = (await badExtRes.json()) as { error: { code: string } };
    assert.equal(badExtJson.error.code, "UNSUPPORTED_FORMAT");

    // 3. Reject corrupt mp4 via ffprobe validation
    const corruptForm = new FormData();
    corruptForm.append("file", new Blob(["not a video"], { type: "video/mp4" }), "fake.mp4");
    const corruptRes = await fetch(`${baseUrl}/api/videos`, {
      method: "POST",
      body: corruptForm,
    });
    assert.equal(corruptRes.status, 400);
    const corruptJson = (await corruptRes.json()) as { error: { code: string } };
    assert.equal(corruptJson.error.code, "FFPROBE_FAILED");

    // Verify tmp directory is clean after rejected upload
    const tmpAfterReject = await readdir(config.storage.tmpDir);
    assert.equal(tmpAfterReject.length, 0);

    // 4. Upload a real MP4
    const uploadForm = new FormData();
    uploadForm.append(
      "file",
      new Blob([new Uint8Array(sampleBytes)], { type: "video/mp4" }),
      "My Demo Clip.mp4",
    );
    const uploadRes = await fetch(`${baseUrl}/api/videos`, {
      method: "POST",
      body: uploadForm,
    });
    assert.equal(uploadRes.status, 201);
    const uploadJson = (await uploadRes.json()) as {
      video: {
        id: string;
        originalFilename: string;
        mediaUrl: string;
        sizeBytes: number;
        metadata: { width: number; height: number; hasAudio: boolean; durationSec: number };
      };
    };
    const uploaded = uploadJson.video;
    assert.ok(uploaded.id);
    assert.equal(uploaded.originalFilename, "My_Demo_Clip.mp4");
    assert.equal(uploaded.sizeBytes, sampleBytes.byteLength);
    assert.equal(uploaded.metadata.width, 320);
    assert.equal(uploaded.metadata.height, 240);
    assert.equal(uploaded.metadata.hasAudio, true);
    assert.ok(uploaded.metadata.durationSec >= 1.1);

    // 5. Full media stream & Range request (206 Partial Content)
    const rangeRes = await fetch(`${baseUrl}${uploaded.mediaUrl}`, {
      headers: { Range: "bytes=0-255" },
    });
    assert.equal(rangeRes.status, 206);
    assert.equal(rangeRes.headers.get("accept-ranges"), "bytes");
    assert.equal(
      rangeRes.headers.get("content-range"),
      `bytes 0-255/${sampleBytes.byteLength}`,
    );
    const chunkBuf = Buffer.from(await rangeRes.arrayBuffer());
    assert.equal(chunkBuf.byteLength, 256);
    assert.deepEqual(chunkBuf, sampleBytes.subarray(0, 256));

    // 6. Out-of-bounds Range returns 416
    const badRangeRes = await fetch(`${baseUrl}${uploaded.mediaUrl}`, {
      headers: { Range: `bytes=${sampleBytes.byteLength + 10}-${sampleBytes.byteLength + 20}` },
    });
    assert.equal(badRangeRes.status, 416);

    await ctx1.app.close();

    // 7. Reopen app on same dataDir to verify SQLite + disk persistence across restarts
    const ctx2 = await buildApp(config, { logger: false });
    await ctx2.app.listen({ port: 0, host: "127.0.0.1" });
    const addr2 = ctx2.app.server.address();
    assert.ok(addr2 && typeof addr2 === "object");
    const baseUrl2 = `http://127.0.0.1:${addr2.port}`;

    const listRes = await fetch(`${baseUrl2}/api/videos`);
    assert.equal(listRes.status, 200);
    const listJson = (await listRes.json()) as { videos: Array<{ id: string }> };
    assert.equal(listJson.videos.length, 1);
    assert.equal(listJson.videos[0]?.id, uploaded.id);

    const inspectRes = await fetch(`${baseUrl2}/api/videos/${uploaded.id}`);
    assert.equal(inspectRes.status, 200);

    await ctx2.app.close();

    // 8. Enforce file size limit (413)
    const smallLimitConfig = loadConfig({
      dataDir,
      maxUploadBytes: 1024,
      speechServiceUrl: "http://127.0.0.1:59999",
    });
    const ctx3 = await buildApp(smallLimitConfig, { logger: false });
    await ctx3.app.listen({ port: 0, host: "127.0.0.1" });
    const addr3 = ctx3.app.server.address();
    assert.ok(addr3 && typeof addr3 === "object");

    const bigForm = new FormData();
    bigForm.append(
      "file",
      new Blob([new Uint8Array(sampleBytes)], { type: "video/mp4" }),
      "too-big.mp4",
    );
    const bigRes = await fetch(`http://127.0.0.1:${addr3.port}/api/videos`, {
      method: "POST",
      body: bigForm,
    });
    assert.equal(bigRes.status, 413);
    const bigJson = (await bigRes.json()) as { error: { code: string } };
    assert.equal(bigJson.error.code, "FILE_TOO_LARGE");

    await ctx3.app.close();
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
