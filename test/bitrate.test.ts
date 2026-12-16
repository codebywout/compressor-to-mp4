import assert from "node:assert/strict";
import test from "node:test";
import { calculateVideoBitrateKbps, mbToBytes, planSizeBudget, resolutionFilter } from "../src/core/bitrate";

test("converts decimal megabytes to bytes", () => assert.equal(mbToBytes(10), 10_000_000));
test("rejects invalid target sizes", () => assert.throws(() => mbToBytes(0)));
test("reserves audio and safety margin", () => {
  const bitrate = calculateVideoBitrateKbps(50, 100, { audioBitrateKbps: 128, keepAudio: true });
  assert.equal(bitrate, 3635);
});
test("does not reserve audio when disabled", () => {
  const withAudio = calculateVideoBitrateKbps(50, 100, { audioBitrateKbps: 128, keepAudio: true });
  const withoutAudio = calculateVideoBitrateKbps(50, 100, { audioBitrateKbps: 128, keepAudio: false });
  assert.ok(withoutAudio > withAudio);
});

test("long lecture at 200 MB auto-reduces audio so video stays usable", () => {
  const duration = 1 * 3600 + 56 * 60 + 56; // ~1h57
  const budget = planSizeBudget(200, duration, { audioBitrateKbps: 128, keepAudio: true });
  assert.equal(budget.audioReduced, true);
  assert.ok(budget.audioBitrateKbps < 128, `audio should drop below 128, got ${budget.audioBitrateKbps}`);
  assert.ok(budget.videoBitrateKbps >= 100, `video should be usable, got ${budget.videoBitrateKbps}`);
  const estMb = (budget.videoBitrateKbps + budget.audioBitrateKbps) * duration / 8 / 1000;
  assert.ok(estMb <= 200, `estimated ${estMb.toFixed(1)} MB should fit in 200`);
});

test("resolution filter targets the short side for landscape and portrait", () => {
  const meta = (width: number, height: number) => ({
    size: 1, duration: 10, width, height, frameRate: 30, videoCodec: "h264",
    audioCodec: null, audioChannels: null, audioSampleRate: null
  });
  const expected = "scale='if(gte(iw,ih),-2,720)':'if(gte(iw,ih),720,-2)'";
  assert.equal(resolutionFilter(meta(1920, 1080), "720p"), expected);
  assert.equal(resolutionFilter(meta(1080, 1920), "720p"), expected);
  // Portrait 720x1280 is already 720p: no upscale/downscale.
  assert.equal(resolutionFilter(meta(720, 1280), "720p"), null);
  assert.equal(resolutionFilter(meta(1920, 1080), "original"), null);
});
