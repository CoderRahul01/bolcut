import assert from "node:assert/strict";
import test from "node:test";
import {
  getFileExtension,
  isAllowedVideoExtension,
  isAllowedVideoMimeType,
  sanitizeFilename,
} from "./index.js";

test("isAllowedVideoExtension accepts supported video extensions case-insensitively", () => {
  assert.equal(isAllowedVideoExtension("clip.mp4"), true);
  assert.equal(isAllowedVideoExtension("CLIP.MOV"), true);
  assert.equal(isAllowedVideoExtension("demo.webm"), true);
  assert.equal(isAllowedVideoExtension("demo.mkv"), true);
  assert.equal(isAllowedVideoExtension("clip.m4v"), true);
  assert.equal(isAllowedVideoExtension("script.sh"), false);
  assert.equal(isAllowedVideoExtension("image.png"), false);
  assert.equal(isAllowedVideoExtension("noext"), false);
});

test("isAllowedVideoMimeType handles parameters and unsupported types", () => {
  assert.equal(isAllowedVideoMimeType("video/mp4"), true);
  assert.equal(isAllowedVideoMimeType("video/webm; codecs=vp9"), true);
  assert.equal(isAllowedVideoMimeType("text/plain"), false);
  assert.equal(isAllowedVideoMimeType("image/jpeg"), false);
});

test("sanitizeFilename strips path traversal and unsafe characters", () => {
  assert.equal(sanitizeFilename("../../etc/passwd.mp4"), "passwd.mp4");
  assert.equal(sanitizeFilename("my clip (final)!.mp4"), "my_clip__final__.mp4");
  assert.equal(getFileExtension("VIDEO.MP4"), ".mp4");
});

test("cut review keeps uncertain speech unless selected and respects deselected high-confidence cuts", async () => {
  const { selectedReviewOperations } = await import("./cut-review.js");
  const cuts = [{ startMs: 100, endMs: 350 }, { startMs: 900, endMs: 1200 }];
  const operations = cuts.map((cut) => ({ type: "cut_segment" as const, ...cut }));
  const plan = {
    status: "proposal" as const, provider: "deterministic" as const, explanation: "Review cuts",
    operations, proposedCuts: [
      { ...cuts[0], confidence: "high" as const, reason: "uh" },
      { ...cuts[1], confidence: "medium" as const, reason: "like" },
    ],
  };
  assert.deepEqual(selectedReviewOperations(plan), [operations[0]]);
  assert.deepEqual(selectedReviewOperations(plan, { "100-350": false, "900-1200": true }), [operations[1]]);
  assert.deepEqual(selectedReviewOperations(plan, { "100-350": false }), []);
});
