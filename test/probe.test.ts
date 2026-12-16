import assert from "node:assert/strict";
import test from "node:test";
import { parseFrameRate, pickFrameRate } from "../src/core/probe";

test("parses fractional and plain frame rates", () => {
  assert.ok(Math.abs(parseFrameRate("30000/1001") - 29.97) < 0.01);
  assert.equal(parseFrameRate("25"), 25);
});

test("invalid frame rates become 0 instead of NaN", () => {
  assert.equal(parseFrameRate("0/0"), 0);
  assert.equal(parseFrameRate(undefined), 0);
  assert.equal(parseFrameRate("abc"), 0);
});

test("prefers avg_frame_rate and ignores absurd TS timebase rates", () => {
  assert.equal(pickFrameRate({ r_frame_rate: "50/1", avg_frame_rate: "25/1" }), 25);
  assert.equal(pickFrameRate({ r_frame_rate: "90000/1", avg_frame_rate: "0/0" }), 0);
  assert.equal(pickFrameRate({ r_frame_rate: "30/1", avg_frame_rate: "0/0" }), 30);
});
