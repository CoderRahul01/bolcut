import assert from "node:assert/strict";
import test from "node:test";
import { buildRevisionSrt } from "./captions.js";
import type { TimelineSegment, VideoTranscript } from "./editing.js";

const transcript = { segments: [{ start: 0, end: 4, text: "Hello uh दुनिया again", words: [
  { word: "Hello", startMs: 100, endMs: 500 },
  { word: "uh", startMs: 1100, endMs: 1400 },
  { word: "दुनिया", startMs: 2100, endMs: 2500 },
  { word: "again", startMs: 3000, endMs: 3500 },
] }] } as VideoTranscript;
const timeline: TimelineSegment[] = [
  { sourceStartMs: 0, sourceEndMs: 1000, outputStartMs: 0, outputEndMs: 1000 },
  { sourceStartMs: 2000, sourceEndMs: 4000, outputStartMs: 1000, outputEndMs: 3000 },
];

test("SRT follows the edited timeline and excludes removed speech", () => {
  assert.equal(buildRevisionSrt(transcript, timeline), "1\n00:00:00,100 --> 00:00:00,500\nHello\n\n2\n00:00:01,100 --> 00:00:02,500\nदुनिया again\n");
});

test("SRT is empty when no timed words remain", () => {
  assert.equal(buildRevisionSrt(transcript, []), "");
  assert.equal(buildRevisionSrt({ ...transcript, segments: [{ start: 0, end: 1, text: "untimed" }] }, timeline), "");
});

test("caption corrections follow source words across cuts and ignore stale transcripts", () => {
  const fix = { segmentIndex: 0, wordIndex: 2, sourceStartMs: 2100, sourceEndMs: 2500, originalText: "दुनिया", text: "दुनिया!" };
  assert.match(buildRevisionSrt(transcript, timeline, [fix]), /दुनिया! again/);
  const original = [{ sourceStartMs: 0, sourceEndMs: 4000, outputStartMs: 0, outputEndMs: 4000 }];
  assert.match(buildRevisionSrt(transcript, original, [fix]), /दुनिया!/);
  assert.doesNotMatch(buildRevisionSrt(transcript, timeline, [{ ...fix, originalText: "old" }]), /दुनिया!/);
  assert.doesNotMatch(buildRevisionSrt(transcript, [{ sourceStartMs: 0, sourceEndMs: 1000, outputStartMs: 0, outputEndMs: 1000 }], [fix]), /दुनिया!/);
});
