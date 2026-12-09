import assert from "node:assert/strict";
import test from "node:test";
import { shortKeptSegments } from "@bolcut/shared";

test("identifies short retained pieces without deleting or inventing cuts", () => {
  const cuts = [
    { type: "cut_segment" as const, startMs: 200, endMs: 600 },
    { type: "cut_segment" as const, startMs: 900, endMs: 1400 },
    { type: "cut_segment" as const, startMs: 1450, endMs: 1800 },
  ];
  assert.equal(shortKeptSegments(cuts, 2000), 3);
  assert.equal(shortKeptSegments([], 100), 0);
  assert.equal(shortKeptSegments([{ type: "cut_segment", startMs: 0, endMs: 2000 }], 2000), 0);
  assert.equal(shortKeptSegments([...cuts].reverse(), 2000), 3);
});
