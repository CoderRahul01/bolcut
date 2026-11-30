import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { createHash } from "node:crypto";
import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { promisify } from "node:util";
import type { ProjectDetailsResponse, RenderJob } from "@bolcut/shared";
import { buildApp } from "./app.js";
import { loadConfig } from "./config.js";

const execFileAsync = promisify(execFile);

async function createSampleAv(filePath: string): Promise<Buffer> {
  await execFileAsync("ffmpeg", [
    "-y",
    "-f",
    "lavfi",
    "-i",
    "testsrc=duration=5:size=640x360:rate=24",
    "-f",
    "lavfi",
    "-i",
    "sine=frequency=440:duration=5",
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

async function pollJob(baseUrl: string, projectId: string, jobId: string): Promise<RenderJob> {
  for (let i = 0; i < 60; i++) {
    const res = await fetch(`${baseUrl}/api/projects/${projectId}/jobs/${jobId}`);
    assert.equal(res.status, 200);
    const body = (await res.json()) as { job: RenderJob };
    if (body.job.status === "succeeded" || body.job.status === "failed") {
      return body.job;
    }
    await new Promise((r) => setTimeout(r, 150));
  }
  throw new Error("Timed out polling render job");
}

test("full project lifecycle: create, command-to-render, range preview, failure preservation, undo, aspect ratio, and MP4 export", async () => {
  const workDir = await mkdtemp(path.join(tmpdir(), "bolcut-proj-test-"));
  const dataDir = path.join(workDir, "data");
  const samplePath = path.join(workDir, "sample.mp4");

  try {
    const sampleBytes = await createSampleAv(samplePath);
    const expectedOrigHash = createHash("sha256").update(sampleBytes).digest("hex");

    const config = loadConfig({
      dataDir,
      speechServiceUrl: "http://127.0.0.1:59999",
    });

    const ctx = await buildApp(config, { logger: false });
    await ctx.app.listen({ port: 0, host: "127.0.0.1" });
    const addr = ctx.app.server.address();
    assert.ok(addr && typeof addr === "object");
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    // 1. Upload source video
    const form = new FormData();
    form.append(
      "file",
      new Blob([new Uint8Array(sampleBytes)], { type: "video/mp4" }),
      "demo.mp4",
    );
    const upRes = await fetch(`${baseUrl}/api/videos`, { method: "POST", body: form });
    assert.equal(upRes.status, 201);
    const { video } = (await upRes.json()) as { video: { id: string } };

    // 2. Create project
    const projRes = await fetch(`${baseUrl}/api/projects`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ videoId: video.id }),
    });
    assert.equal(projRes.status, 201);
    const projDetails = (await projRes.json()) as ProjectDetailsResponse;
    const projectId = projDetails.project.id;
    assert.equal(projDetails.project.activeRevisionNumber, 0);

    // 3. Ambiguous command returns 422 clarification without modifying project
    const clarifyRes = await fetch(`${baseUrl}/api/projects/${projectId}/edits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "Make it awesome please" }),
    });
    assert.equal(clarifyRes.status, 422);

    // 3b. Conversational intro + compound edit works directly
    const convRes = await fetch(`${baseUrl}/api/projects/${projectId}/edits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        command: "Okay, what I want you to do is remove the first 1 seconds and make my voice clearer.",
      }),
    });
    assert.equal(convRes.status, 202);
    const { job: convJob } = (await convRes.json()) as { job: RenderJob };
    const convDone = await pollJob(baseUrl, projectId, convJob.id);
    assert.equal(convDone.status, "succeeded", convDone.error ?? undefined);

    // Undo back to Rev 0 for subsequent assertions
    await fetch(`${baseUrl}/api/projects/${projectId}/undo`, { method: "POST" });

    // 3c. Compact request returns structured proposal without mutating state
    const propRes = await fetch(`${baseUrl}/api/projects/${projectId}/edits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        command: "This video is too long. Remove unnecessary pauses and make it more compact.",
      }),
    });
    assert.equal(propRes.status, 200);
    const propJson = (await propRes.json()) as {
      proposed: boolean;
      plan: { status: string; operations: unknown[] };
    };
    assert.equal(propJson.proposed, true);
    assert.equal(propJson.plan.status, "proposal");
    assert.ok(propJson.plan.operations.length >= 1);

    // 4. Hinglish trim_start command -> async render -> Rev 2
    const edit1Res = await fetch(`${baseUrl}/api/projects/${projectId}/edits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "Starting ke 1 seconds hata do" }),
    });
    assert.equal(edit1Res.status, 202);
    const { job: job1 } = (await edit1Res.json()) as { job: RenderJob };
    const done1 = await pollJob(baseUrl, projectId, job1.id);
    assert.equal(done1.status, "succeeded", done1.error ?? undefined);
    const revAfterEdit1 = done1.targetRevisionNumber!;
    assert.ok(revAfterEdit1 >= 1);

    const afterEdit1 = (await (
      await fetch(`${baseUrl}/api/projects/${projectId}`)
    ).json()) as ProjectDetailsResponse;
    assert.equal(afterEdit1.project.activeRevisionNumber, revAfterEdit1);
    assert.ok(afterEdit1.activeRevision.metadata.durationSec <= 4.3);

    // Range request on preview rev
    const rangeRes = await fetch(`${baseUrl}${afterEdit1.activeRevision.previewMediaUrl}`, {
      headers: { Range: "bytes=0-255" },
    });
    assert.equal(rangeRes.status, 206);

    // 5. Failing edit (remove_silence on continuous sine wave) preserves active rev
    const failEditRes = await fetch(`${baseUrl}/api/projects/${projectId}/edits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "Remove unnecessary pauses" }),
    });
    assert.equal(failEditRes.status, 202);
    const { job: failJob } = (await failEditRes.json()) as { job: RenderJob };
    const failDone = await pollJob(baseUrl, projectId, failJob.id);
    assert.equal(failDone.status, "failed");

    const afterFail = (await (
      await fetch(`${baseUrl}/api/projects/${projectId}`)
    ).json()) as ProjectDetailsResponse;
    assert.equal(afterFail.project.activeRevisionNumber, revAfterEdit1);
    assert.ok(afterFail.project.lastError);

    // 6. Undo restores Rev 0
    const undoRes = await fetch(`${baseUrl}/api/projects/${projectId}/undo`, {
      method: "POST",
    });
    assert.equal(undoRes.status, 200);
    const afterUndo = (await undoRes.json()) as ProjectDetailsResponse;
    assert.equal(afterUndo.project.activeRevisionNumber, 0);
    assert.ok(afterUndo.activeRevision.metadata.durationSec >= 4.8);

    // 7. Aspect ratio command -> next Rev (720x1280)
    const reelRes = await fetch(`${baseUrl}/api/projects/${projectId}/edits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ command: "Make this an Instagram Reel" }),
    });
    assert.equal(reelRes.status, 202);
    const { job: reelJob } = (await reelRes.json()) as { job: RenderJob };
    const reelDone = await pollJob(baseUrl, projectId, reelJob.id);
    assert.equal(reelDone.status, "succeeded", reelDone.error ?? undefined);
    assert.ok((reelDone.targetRevisionNumber ?? 0) > revAfterEdit1);

    const afterReel = (await (
      await fetch(`${baseUrl}/api/projects/${projectId}`)
    ).json()) as ProjectDetailsResponse;
    assert.equal(afterReel.activeRevision.metadata.width, 720);
    assert.equal(afterReel.activeRevision.metadata.height, 1280);

    // 8. Export MP4
    const expRes = await fetch(`${baseUrl}/api/projects/${projectId}/export`, {
      method: "POST",
    });
    assert.equal(expRes.status, 202);
    const { job: expJob } = (await expRes.json()) as { job: RenderJob };
    const expDone = await pollJob(baseUrl, projectId, expJob.id);
    assert.equal(expDone.status, "succeeded", expDone.error ?? undefined);
    assert.ok(expDone.exportMediaUrl);

    const dlRes = await fetch(`${baseUrl}${expDone.exportMediaUrl}?download=1`);
    assert.equal(dlRes.status, 200);
    assert.ok(dlRes.headers.get("content-disposition")?.includes("attachment"));
    const dlBuf = await dlRes.arrayBuffer();
    assert.ok(dlBuf.byteLength > 1000);

    // 9. Verify original upload file in /data/originals was never modified
    const origRecord = ctx.repo.findById(video.id);
    assert.ok(origRecord);
    const origBytesOnDisk = await readFile(
      path.join(config.storage.originalsDir, origRecord.storageRelPath),
    );
    const actualOrigHash = createHash("sha256").update(origBytesOnDisk).digest("hex");
    assert.equal(actualOrigHash, expectedOrigHash);

    await ctx.app.close();
  } finally {
    await rm(workDir, { recursive: true, force: true });
  }
});
