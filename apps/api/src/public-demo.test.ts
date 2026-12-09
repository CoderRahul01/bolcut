import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type { HealthResponse, ProjectDetailsResponse, VideoAsset } from "@bolcut/shared";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

const execFileAsync = promisify(execFile);

async function makeTestMp4(filePath: string, durationSec: number): Promise<Buffer> {
  await execFileAsync("ffmpeg", [
    "-y",
    "-f",
    "lavfi",
    "-i",
    `testsrc=duration=${durationSec}:size=320x240:rate=15`,
    "-f",
    "lavfi",
    "-i",
    `sine=frequency=440:duration=${durationSec}`,
    "-c:v",
    "libx264",
    "-preset",
    "ultrafast",
    "-pix_fmt",
    "yuv420p",
    "-c:a",
    "aac",
    "-shortest",
    filePath,
  ]);
  return readFile(filePath);
}

function extractCookieValue(setCookie: string | null): string {
  assert.ok(setCookie, "Expected Set-Cookie header");
  const pair = setCookie.split(";")[0] ?? "";
  assert.ok(pair.startsWith("bolcut_session="), `Unexpected cookie: ${pair}`);
  return pair;
}

test("public demo enforces session isolation, duration cap, non-cache headers, and sanitized health", async () => {
  const workDir = await mkdtemp(path.join(tmpdir(), "bolcut-public-test-"));
  const dataDir = path.join(workDir, "data");
  const shortClipPath = path.join(workDir, "short.mp4");
  const longClipPath = path.join(workDir, "long.mp4");

  const config = loadConfig({
    dataDir,
    port: 0,
    host: "127.0.0.1",
    publicDemoMode: true,
    maxUploadBytes: 25 * 1024 * 1024,
    maxVideoDurationSec: 5,
    maxRecordingSec: 30,
    maxConcurrentRenders: 2,
    maxConcurrentTranscriptions: 2,
    publicStorageQuotaBytes: 200 * 1024 * 1024,
    maxVideosPerSession: 3,
  });

  const { app } = await buildApp(config, { logger: false });
  const address = await app.listen({ port: 0, host: "127.0.0.1" });

  try {
    const shortBytes = await makeTestMp4(shortClipPath, 2);
    const longBytes = await makeTestMp4(longClipPath, 7);

    // 1. Health endpoint sanitizes paths & disables paid LLM in public demo mode
    const healthRes = await fetch(`${address}/health`);
    assert.equal(healthRes.status, 200);
    assert.match(healthRes.headers.get("cache-control") ?? "", /no-store/);
    const health = (await healthRes.json()) as HealthResponse;
    assert.equal(health.storage.dataDir, "isolated");
    assert.equal(health.ffmpeg.path, null);
    assert.equal(health.ffprobe.path, null);
    assert.equal(health.publicDemo?.enabled, true);
    assert.equal(health.publicDemo?.maxUploadMb, 25);

    // 2. Session A uploads short clip
    const formA = new FormData();
    formA.append("file", new Blob([new Uint8Array(shortBytes)], { type: "video/mp4" }), "clipA.mp4");
    const uploadA = await fetch(`${address}/api/videos`, {
      method: "POST",
      body: formA,
    });
    assert.equal(uploadA.status, 201);
    const cookieA = extractCookieValue(uploadA.headers.get("set-cookie"));
    const bodyA = (await uploadA.json()) as { video: VideoAsset };

    // Create project in Session A
    const projResA = await fetch(`${address}/api/projects`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        cookie: cookieA,
      },
      body: JSON.stringify({ videoId: bodyA.video.id }),
    });
    assert.equal(projResA.status, 201);
    const projA = (await projResA.json()) as ProjectDetailsResponse;

    // 3. Session B initializes its own session & verifies strict ownership isolation
    const listB = await fetch(`${address}/api/videos`);
    assert.equal(listB.status, 200);
    const cookieB = extractCookieValue(listB.headers.get("set-cookie"));
    const listBodyB = (await listB.json()) as { videos: VideoAsset[] };
    assert.equal(listBodyB.videos.length, 0);

    // Session B cannot read Session A's video, media stream, project, or apply edits
    const crossVideo = await fetch(`${address}/api/videos/${bodyA.video.id}`, {
      headers: { cookie: cookieB },
    });
    assert.equal(crossVideo.status, 404);

    const crossMedia = await fetch(`${address}/api/videos/${bodyA.video.id}/media`, {
      headers: { cookie: cookieB },
    });
    assert.equal(crossMedia.status, 404);

    const crossProj = await fetch(`${address}/api/projects/${projA.project.id}`, {
      headers: { cookie: cookieB },
    });
    assert.equal(crossProj.status, 404);

    const crossCaptions = await fetch(`${address}/api/projects/${projA.project.id}/captions`, { headers: { cookie: cookieB } });
    assert.equal(crossCaptions.status, 404);
    const crossCorrection = await fetch(`${address}/api/projects/${projA.project.id}/captions`, { method: "PUT", headers: { "content-type": "application/json", cookie: cookieB }, body: JSON.stringify({}) });
    assert.equal(crossCorrection.status, 404);
    const crossAiConnection = await fetch(`${address}/api/projects/${projA.project.id}/ai-connection`, { headers: { cookie: cookieB } });
    assert.equal(crossAiConnection.status, 404);
    const crossAiChange = await fetch(`${address}/api/projects/${projA.project.id}/ai-connection`, { method: "PUT", headers: { "content-type": "application/json", cookie: cookieB }, body: JSON.stringify({ provider: "claude", consent: true }) });
    assert.equal(crossAiChange.status, 404);
    const crossExternalPlan = await fetch(`${address}/api/projects/${projA.project.id}/external-plan`, { method: "POST", headers: { "content-type": "application/json", cookie: cookieB }, body: JSON.stringify({ baseRevisionNumber: 0, operations: [{ type: "cut_segment", startMs: 0, endMs: 1000 }] }) });
    assert.equal(crossExternalPlan.status, 404);

    const crossEdit = await fetch(`${address}/api/projects/${projA.project.id}/edits`, {
      method: "POST",
      headers: { "content-type": "application/json", cookie: cookieB },
      body: JSON.stringify({ command: "Remove first 1 second" }),
    });
    assert.equal(crossEdit.status, 404);

    // 4. Duration cap rejects > maxVideoDurationSec cleanly
    const formLong = new FormData();
    formLong.append("file", new Blob([new Uint8Array(longBytes)], { type: "video/mp4" }), "too-long.mp4");
    const uploadLong = await fetch(`${address}/api/videos`, {
      method: "POST",
      headers: { cookie: cookieB },
      body: formLong,
    });
    assert.equal(uploadLong.status, 400);
    const longErr = (await uploadLong.json()) as { error: { code: string } };
    assert.equal(longErr.error.code, "VIDEO_TOO_LONG");

    // 5. Session A can stream its own video with Range 206 + private no-store cache header
    const rangeA = await fetch(`${address}/api/projects/${projA.project.id}/revisions/0/media`, {
      headers: { cookie: cookieA, range: "bytes=0-255" },
    });
    assert.equal(rangeA.status, 206);
    assert.match(rangeA.headers.get("cache-control") ?? "", /no-store/);
  } finally {
    await app.close();
    await rm(workDir, { recursive: true, force: true });
  }
});
