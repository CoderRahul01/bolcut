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
