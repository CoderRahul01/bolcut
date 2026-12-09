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

test("pause commands expose actual cuts for review and protect transcript speech", async () => {
  const workDir = await mkdtemp(path.join(tmpdir(), "bolcut-pause-review-"));
  let ctx: Awaited<ReturnType<typeof buildApp>> | undefined;
  try {
    const source = path.join(workDir, "source.mp4");
    await execFileAsync("ffmpeg", ["-y", "-f", "lavfi", "-i", "testsrc=duration=5:size=320x240:rate=24", "-f", "lavfi", "-i", "aevalsrc='if(between(t,1,2)+between(t,3,4),0,0.2*sin(2*PI*440*t))':s=44100:d=5", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", "-shortest", source]);
    ctx = await buildApp(loadConfig({ dataDir: path.join(workDir, "data"), speechServiceUrl: "http://127.0.0.1:59999" }), { logger: false });
    await ctx.app.listen({ port: 0, host: "127.0.0.1" });
    const address = ctx.app.server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(await readFile(source))], { type: "video/mp4" }), "source.mp4");
    const { video } = await (await fetch(`${base}/api/videos`, { method: "POST", body: form })).json() as { video: { id: string } };
    const details = await (await fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ videoId: video.id }) })).json() as ProjectDetailsResponse;
    const id = details.project.id;
    const importPlan = (value: unknown) => fetch(`${base}/api/projects/${id}/external-plan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
    assert.equal((await importPlan({ baseRevisionNumber: 0, operations: [{ type: "remove_silence" }] })).status, 400);
    assert.equal((await importPlan({ baseRevisionNumber: 5, operations: [{ type: "cut_segment", startMs: 100, endMs: 500 }] })).status, 409);
    assert.equal((await importPlan({ baseRevisionNumber: 0, operations: [{ type: "cut_segment", startMs: 100, endMs: 9000 }] })).status, 400);
    const reviewed = await (await importPlan({ baseRevisionNumber: 0, operations: [{ type: "cut_segment", startMs: 100, endMs: 500 }, { type: "normalize_audio", targetLufs: -16 }] })).json() as { status: string; provider: string; warnings: string[]; proposedCuts: Array<{ startMs: number; endMs: number }> };
    assert.ok(reviewed.warnings.some((warning) => warning.includes("Short retained sections:")));
    assert.equal(reviewed.status, "proposal");
    assert.equal(reviewed.provider, "external");
    assert.deepEqual(reviewed.proposedCuts.map(({ startMs, endMs }) => ({ startMs, endMs })), [{ startMs: 100, endMs: 500 }]);
    assert.equal(ctx.projectRepo.getProjectDetails(id)?.activeRevision.revisionNumber, 0);
    const requestPlan = () => fetch(`${base}/api/projects/${id}/plan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command: "Remove unnecessary pauses" }) });
    const untranscribed = await (await requestPlan()).json() as { requiresTranscript?: boolean };
    assert.equal(untranscribed.requiresTranscript, true);
    const prematureExport = await fetch(`${base}/api/projects/${id}/export`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ includeCaptions: true }) });
    assert.equal(prematureExport.status, 422);
    ctx.projectRepo.upsertVideoTranscriptProcessing(video.id);
    ctx.projectRepo.completeVideoTranscript(video.id, { language: "en", durationSec: 5, fullText: "quiet speech", segments: [{ start: 1.4, end: 1.6, text: "quiet speech", words: [{ word: "quiet", startMs: 1400, endMs: 1600 }] }] });
    const correction = { segmentIndex: 0, wordIndex: 0, sourceStartMs: 1400, sourceEndMs: 1600, originalText: "quiet", text: "corrected" };
    const saveCaption = (value: unknown) => fetch(`${base}/api/projects/${id}/captions`, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(value) });
    assert.equal((await saveCaption(correction)).status, 200);
    assert.equal((await saveCaption({ ...correction, originalText: "stale" })).status, 409);
    assert.equal((await saveCaption({ ...correction, text: "\n" })).status, 400);
    assert.deepEqual((await (await fetch(`${base}/api/projects/${id}/captions`)).json() as { corrections: unknown[] }).corrections, [correction]);
    assert.equal(ctx.projectRepo.getVideoTranscript(video.id)?.segments[0]?.words?.[0]?.word, "quiet");
    const plan = await (await requestPlan()).json() as { baseRevisionNumber: number; operations: Array<{ type: string; startMs?: number; endMs?: number }>; proposedCuts: Array<{ startMs: number; endMs: number }> };
    assert.equal(plan.baseRevisionNumber, 0);
    assert.ok(plan.proposedCuts.length >= 2);
    assert.ok(plan.operations.every((op) => op.type !== "remove_silence"));
    assert.deepEqual(plan.operations.filter((op) => op.type === "cut_segment").map(({startMs, endMs}) => ({startMs, endMs})), plan.proposedCuts.map(({startMs, endMs}) => ({startMs, endMs})));
    assert.ok(plan.proposedCuts.every((cut) => cut.endMs <= 1280 || cut.startMs >= 1720));
    const paced = async (pacing: string, endpoint = "plan") => {
      const response = await fetch(`${base}/api/projects/${id}/${endpoint}`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command: "Remove unnecessary pauses", pacing }) });
      return { response, body: await response.json() as { proposed?: boolean; plan?: { proposedCuts?: Array<{ startMs: number; endMs: number }> }; proposedCuts?: Array<{ startMs: number; endMs: number }> } };
    };
    const tight = await paced("tight");
    const balanced = await paced("balanced");
    const relaxed = await paced("relaxed");
    const duration = (cuts: Array<{ startMs: number; endMs: number }> = []) => cuts.reduce((sum, cut) => sum + cut.endMs - cut.startMs, 0);
    assert.ok(duration(tight.body.proposedCuts) > duration(balanced.body.proposedCuts), "tight pacing removes more of the same silence");
    assert.equal(duration(relaxed.body.proposedCuts), 0, "relaxed pacing leaves one-second pauses intact");
    const editPlan = await paced("balanced", "edits");
    assert.equal(editPlan.body.proposed, true);
    assert.deepEqual(editPlan.body.plan?.proposedCuts, balanced.body.proposedCuts, "voice-command and deferred planning use the same pacing");
    assert.equal((await paced("invalid")).response.status, 400);
    const chosen = plan.operations.filter((op) => op.type === "cut_segment").at(-1)!;
    const unsafe = await fetch(`${base}/api/projects/${id}/edits`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operations: [{ type: "remove_silence" }] }) });
    assert.equal(unsafe.status, 400);
    const render = await fetch(`${base}/api/projects/${id}/edits`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operations: [chosen], expectedRevisionNumber: plan.baseRevisionNumber }) });
    assert.equal(render.status, 202);
    const { job } = await render.json() as { job: RenderJob };
    const finished = await pollJob(base, id, job.id);
    assert.equal(finished.status, "succeeded", finished.error ?? undefined);
    assert.deepEqual((await (await fetch(`${base}/api/projects/${id}/captions`)).json() as { corrections: unknown[] }).corrections, [correction]);
    const after = await (await fetch(`${base}/api/projects/${id}`)).json() as ProjectDetailsResponse;
    assert.ok(after.activeRevision.timelineMap.some((range) => range.sourceStartMs <= 1400 && range.sourceEndMs >= 1600));
    const captionExport = await fetch(`${base}/api/projects/${id}/export`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ includeCaptions: true }) });
    assert.equal(captionExport.status, 202);
    const exportedJob = (await captionExport.json() as { job: RenderJob }).job;
    const exported = await pollJob(base, id, exportedJob.id);
    assert.equal(exported.status, "succeeded", exported.error ?? undefined);
    assert.equal(((await (await fetch(`${base}/api/projects/${id}`)).json()) as ProjectDetailsResponse).latestJob?.id, exportedJob.id);
    assert.equal((await saveCaption({ ...correction, text: "new correction" })).status, 200);
    assert.equal(((await (await fetch(`${base}/api/projects/${id}`)).json()) as ProjectDetailsResponse).latestJob, null, "changed captions must invalidate the previous export download");
    const stale = await fetch(`${base}/api/projects/${id}/edits`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ operations: [chosen], expectedRevisionNumber: plan.baseRevisionNumber }) });
    assert.equal(stale.status, 409);
    assert.equal((await stale.json() as { error: { code: string } }).error.code, "STALE_REVISION");
  } finally {
    await ctx?.app.close();
    await rm(workDir, { recursive: true, force: true });
  }
});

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

    // 5. A render that would silently drop a short kept span fails and preserves the active revision.
    const failEditRes = await fetch(`${baseUrl}/api/projects/${projectId}/edits`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ operations: [{ type: "cut_segment", startMs: 500, endMs: 1000 }, { type: "cut_segment", startMs: 1050, endMs: 1500 }] }),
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

test("project AI consent pins providers, free pricing and review without paid fallback", async () => {
  const workDir = await mkdtemp(path.join(tmpdir(), "bolcut-consent-test-"));
  const oldEnv = { anthropic: process.env.ANTHROPIC_API_KEY, router: process.env.OPENROUTER_API_KEY, publicMode: process.env.PUBLIC_DEMO_MODE, priority: process.env.PLANNER_PRIORITY, base: process.env.OPENROUTER_BASE_URL, models: process.env.OPENROUTER_MODELS };
  const realFetch = globalThis.fetch;
  let calls = 0;
  const routerCalls: Array<Record<string, unknown>> = [];
  let routerUnavailable = false;
  let ctx: Awaited<ReturnType<typeof buildApp>> | undefined;
  try {
    process.env.ANTHROPIC_API_KEY = "test-only-key";
    process.env.OPENROUTER_API_KEY = "test-only-router-key";
    process.env.PUBLIC_DEMO_MODE = "false";
    process.env.PLANNER_PRIORITY = "openrouter";
    process.env.OPENROUTER_BASE_URL = "https://invalid.example/v1";
    process.env.OPENROUTER_MODELS = "paid/model";
    globalThis.fetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = input instanceof Request ? input.url : String(input);
      if (url === "https://api.anthropic.com/v1/messages") {
        calls++;
        return new Response(JSON.stringify({ content: [{ type: "text", text: JSON.stringify({ status: "planned", operations: [{ type: "cut_segment", startMs: 500, endMs: 1000 }], proposedCuts: [{ startMs: 2000, endMs: 2300, reason: "incorrect", confidence: "high" }], explanation: "Suggested cut" }) }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url === "https://openrouter.ai/api/v1/chat/completions") {
        routerCalls.push(JSON.parse(String(init?.body)) as Record<string, unknown>);
        if (routerUnavailable) return new Response("rate limited", { status: 429 });
        return new Response(JSON.stringify({ choices: [{ message: { content: JSON.stringify({ status: "planned", operations: [{ type: "cut_segment", startMs: 600, endMs: 900 }], explanation: "Suggested cut" }) } }] }), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.startsWith("https://")) throw new Error("Unexpected external provider");
      return realFetch(input, init);
    }) as typeof fetch;
    const source = path.join(workDir, "source.mp4");
    const bytes = await createSampleAv(source);
    ctx = await buildApp(loadConfig({ dataDir: path.join(workDir, "data"), publicDemoMode: false }), { logger: false });
    await ctx.app.listen({ port: 0, host: "127.0.0.1" });
    const address = ctx.app.server.address();
    assert.ok(address && typeof address === "object");
    const base = `http://127.0.0.1:${address.port}`;
    const form = new FormData();
    form.append("file", new Blob([new Uint8Array(bytes)], { type: "video/mp4" }), "source.mp4");
    const { video } = await (await fetch(`${base}/api/videos`, { method: "POST", body: form })).json() as { video: { id: string } };
    const details = await (await fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ videoId: video.id }) })).json() as ProjectDetailsResponse;
    const id = details.project.id;
    ctx.projectRepo.upsertVideoTranscriptProcessing(video.id);
    ctx.projectRepo.completeVideoTranscript(video.id, { language: "en", durationSec: 5, fullText: "hello there", segments: [{ start: 0, end: 2, text: "hello there", words: [{ word: "hello", startMs: 100, endMs: 300 }, { word: "there", startMs: 1200, endMs: 1500 }] }] });
    const settings = `${base}/api/projects/${id}/ai-connection`;
    const setProvider = (body: unknown) => fetch(settings, { method: "PUT", headers: { "content-type": "application/json" }, body: JSON.stringify(body) });
    const plan = () => fetch(`${base}/api/projects/${id}/plan`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command: "Cut the unnecessary part" }) });
    assert.equal((await (await fetch(settings)).json() as { provider: string }).provider, "local");
    await plan();
    assert.equal(calls, 0);
    assert.equal((await setProvider({ provider: "claude" })).status, 400);
    assert.equal((await setProvider({ provider: "claude", consent: true })).status, 200);
    const secondForm = new FormData();
    secondForm.append("file", new Blob([new Uint8Array(bytes)], { type: "video/mp4" }), "second.mp4");
    const secondVideo = (await (await fetch(`${base}/api/videos`, { method: "POST", body: secondForm })).json() as { video: { id: string } }).video;
    const secondProject = await (await fetch(`${base}/api/projects`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ videoId: secondVideo.id }) })).json() as ProjectDetailsResponse;
    assert.equal((await (await fetch(`${base}/api/projects/${secondProject.project.id}/ai-connection`)).json() as { provider: string }).provider, "local");
    const result = await (await plan()).json() as { provider: string; status: string; operations: Array<{ type: string; startMs: number; endMs: number }>; proposedCuts: Array<{ startMs: number; endMs: number }> };
    assert.equal(calls, 1);
    assert.equal(result.provider, "claude");
    assert.equal(result.status, "proposal");
    assert.deepEqual(result.proposedCuts.map(({ startMs, endMs }) => ({ startMs, endMs })), [{ startMs: 500, endMs: 1000 }]);
    const response = await fetch(`${base}/api/projects/${id}/edits`, { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ command: "Cut the unnecessary part" }) });
    assert.equal((await response.json() as { proposed: boolean }).proposed, true);
    assert.equal((await setProvider({ provider: "local" })).status, 200);
    const count = calls;
    await plan();
    assert.equal(calls, count);
    assert.equal(routerCalls.length, 0);
    assert.equal((await setProvider({ provider: "nemotron-free" })).status, 400);
    assert.equal((await setProvider({ provider: "nemotron-free", consent: true })).status, 200);
    const routerPlan = await (await plan()).json() as { provider: string; status: string };
    assert.equal(routerPlan.provider, "openrouter");
    assert.equal(routerPlan.status, "proposal");
    assert.equal(routerCalls[0]?.model, "nvidia/nemotron-3-ultra-550b-a55b:free");
    assert.deepEqual(routerCalls[0]?.provider, { max_price: { prompt: 0, completion: 0, request: 0, image: 0 } });
    assert.equal((await setProvider({ provider: "openrouter-free", consent: true })).status, 200);
    await plan();
    assert.equal(routerCalls[1]?.model, "openrouter/free");
    routerUnavailable = true;
    const fallback = await (await plan()).json() as { provider: string };
    assert.equal(fallback.provider, "deterministic");
    assert.equal(routerCalls.length, 3, "a free-model failure must not cascade to paid models or another provider");
    assert.equal(calls, count, "a free-model failure must not invoke Claude");
    assert.equal((await setProvider({ provider: "local" })).status, 200);
  } finally {
    globalThis.fetch = realFetch;
    for (const [key, value] of [["ANTHROPIC_API_KEY", oldEnv.anthropic], ["OPENROUTER_API_KEY", oldEnv.router], ["PUBLIC_DEMO_MODE", oldEnv.publicMode], ["PLANNER_PRIORITY", oldEnv.priority], ["OPENROUTER_BASE_URL", oldEnv.base], ["OPENROUTER_MODELS", oldEnv.models]] as const) {
      if (value === undefined) delete process.env[key]; else process.env[key] = value;
    }
    await ctx?.app.close();
    await rm(workDir, { recursive: true, force: true });
  }
});
