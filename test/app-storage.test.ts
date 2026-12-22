import assert from "node:assert/strict";
import test from "node:test";
import { MIGRATED_TERM_LIST, parseEncoderSupport, parseHistoryJson, parsePreferencesJson, readTermLists, sanitizeTermLists } from "../src/core/app-storage";

test("parses valid preferences and clamps concurrency", () => {
  const preferences = parsePreferencesJson(JSON.stringify({
    mode: "compress",
    targetMb: 40,
    concurrency: 99,
    audioBitrate: "160",
    videoCodec: "h264",
    preset: "fast",
    resolution: "720p",
    frameRate: "30",
    keepAudio: true,
    advanced: false,
    theme: "dark"
  }));
  assert.equal(preferences?.concurrency, 8); // clamped from 99
  assert.equal(preferences?.theme, "dark");
  assert.equal(preferences?.videoCodec, "h264");
});

test("rejects invalid preference values without throwing", () => {
  assert.equal(parsePreferencesJson("{"), null);
  assert.equal(parsePreferencesJson("null"), null);
  const preferences = parsePreferencesJson(JSON.stringify({
    mode: "explode",
    targetMb: -1,
    concurrency: "fast",
    audioBitrate: "999",
    videoCodec: "av1",
    theme: "neon"
  }));
  assert.deepEqual(preferences, {});
});

test("parses valid history and drops corrupt entries", () => {
  const history = parseHistoryJson(JSON.stringify([
    {
      id: "1",
      inputPath: "C:\\a.ts",
      outputPath: "C:\\a.mp4",
      finishedAt: "2026-01-01T00:00:00.000Z",
      originalBytes: 100,
      outputBytes: 50,
      status: "completed",
      durationSeconds: 12
    },
    { id: 2, inputPath: "bad" },
    {
      id: "3",
      inputPath: "C:\\b.ts",
      outputPath: null,
      finishedAt: "2026-01-02T00:00:00.000Z",
      originalBytes: 10,
      outputBytes: null,
      status: "failed",
      error: "boom",
      durationSeconds: null
    }
  ]));
  assert.equal(history.length, 2);
  assert.equal(history[0].status, "completed");
  assert.equal(history[1].status, "failed");
});

test("handles empty and corrupt history", () => {
  assert.deepEqual(parseHistoryJson(null), []);
  assert.deepEqual(parseHistoryJson(""), []);
  assert.deepEqual(parseHistoryJson("{"), []);
  assert.deepEqual(parseHistoryJson("\"nope\""), []);
});

test("detects encoder support from ffmpeg listing text", () => {
  assert.deepEqual(parseEncoderSupport(" V..... libx264\n V..... libx265\n A..... aac"), { h264: true, h265: true, aac: true });
  assert.deepEqual(parseEncoderSupport(" V..... libx264\n A..... aac"), { h264: true, h265: false, aac: true });
  assert.deepEqual(parseEncoderSupport(""), { h264: false, h265: false, aac: false });
});

test("keeps transcribe preferences and drops unknown models or languages", () => {
  const valid = parsePreferencesJson(JSON.stringify({ mode: "transcribe", transcriptLanguage: "nl", whisperModel: "large-v3-turbo" }));
  assert.equal(valid?.mode, "transcribe");
  assert.equal(valid?.transcriptLanguage, "nl");
  assert.equal(valid?.whisperModel, "large-v3-turbo");
  const invalid = parsePreferencesJson(JSON.stringify({ mode: "dictate", transcriptLanguage: "xx", whisperModel: "huge" }));
  assert.equal(invalid?.mode, undefined);
  assert.equal(invalid?.transcriptLanguage, undefined);
  assert.equal(invalid?.whisperModel, undefined);
});

test("turns the single term list of 1.5.0 into the first course list", () => {
  const preferences = parsePreferencesJson(JSON.stringify({ transcriptTerms: "Bellman, nutsfunctie" }));
  assert.deepEqual(preferences?.termLists, [{ name: MIGRATED_TERM_LIST, terms: "Bellman, nutsfunctie" }]);
  assert.equal(preferences?.activeTermList, MIGRATED_TERM_LIST);
  // An empty old list does not create a course.
  assert.equal(parsePreferencesJson(JSON.stringify({ transcriptTerms: "  " }))?.termLists, undefined);
  // Once lists exist, the old field is ignored (also after deleting every list).
  assert.equal(parsePreferencesJson(JSON.stringify({ transcriptTerms: "oud", termLists: [] }))?.termLists, undefined);
});

test("keeps valid course lists and only a chosen list that exists", () => {
  const { lists, active } = readTermLists({
    termLists: [
      { name: "  Ethiek  ", terms: "deugdethiek" },
      { name: "ethiek", terms: "dubbel" },
      { name: "", terms: "zonder naam" },
      { name: "AI", terms: 5 },
      null,
      { name: "x".repeat(60), terms: "t".repeat(6000) }
    ],
    activeTermList: "Statistiek"
  });
  assert.deepEqual(lists.map((list) => list.name), ["Ethiek", "x".repeat(40)]);
  assert.equal(lists[1].terms.length, 5000);
  assert.equal(active, "");
  assert.equal(readTermLists({ termLists: [{ name: "AI", terms: "" }], activeTermList: "AI" }).active, "AI");
  assert.equal(sanitizeTermLists(Array.from({ length: 50 }, (_, i) => ({ name: `Vak ${i}`, terms: "" }))).length, 30);
});

test("keeps a valid language per course", () => {
  assert.deepEqual(sanitizeTermLists([{ name: "AI", terms: "", language: "en" }, { name: "Ethiek", terms: "", language: "xx" }]), [
    { name: "AI", terms: "", language: "en" }, { name: "Ethiek", terms: "" }
  ]);
});
