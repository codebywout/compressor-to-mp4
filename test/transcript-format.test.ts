import assert from "node:assert/strict";
import test from "node:test";
import { capitalizeSentences, cleanSegments, formatParagraphs, formatSrt, formatStamp, parseWhisperJson, Segment, wrapSubtitle } from "../src/core/transcript-format";

const json = (items: Array<[number, number, string]>): string => JSON.stringify({
  result: { language: "nl" },
  transcription: items.map(([from, to, text]) => ({ offsets: { from, to }, text }))
});

test("reads whisper JSON segments and skips empty ones", () => {
  assert.deepEqual(parseWhisperJson("﻿" + json([[0, 2500, " Hallo  allemaal."], [2500, 3000, "  "], [3000, 5200, " Welkom."]])), [
    { from: 0, to: 2500, text: "Hallo allemaal." },
    { from: 3000, to: 5200, text: "Welkom." }
  ]);
  assert.throws(() => parseWhisperJson("{\"oops\""), /onleesbaar/);
  assert.throws(() => parseWhisperJson("{}"), /onverwacht/);
});

test("collapses a loop that runs across segments and keeps the times of what is left", () => {
  const loop = "dat in ons";
  const segments: Segment[] = [
    { from: 0, to: 4000, text: `Vandaar natuurlijk ${loop} ${loop}` },
    { from: 4000, to: 8000, text: `${loop} ${loop}` },
    { from: 8000, to: 12000, text: `${loop} model.` }
  ];
  const { segments: cleaned } = cleanSegments(segments);
  assert.deepEqual(cleaned, [
    { from: 0, to: 4000, text: "Vandaar natuurlijk dat in ons" },
    { from: 8000, to: 12000, text: "model." }
  ]);
});

test("corrects terms per segment without moving text between segments", () => {
  const { segments, termCorrections } = cleanSegments([
    { from: 0, to: 3000, text: "De Belman-vergelijking is" },
    { from: 3000, to: 6000, text: "recursief. Nudge-functie." }
  ], "Bellman");
  assert.equal(termCorrections, 1);
  assert.deepEqual(segments.map((segment) => segment.text), ["De Bellman-vergelijking is", "recursief. Nudge-functie."]);
});

test("formats time stamps", () => {
  assert.equal(formatStamp(0), "[00:00]");
  assert.equal(formatStamp(754_900), "[12:34]");
  assert.equal(formatStamp(3_723_000), "[1:02:03]");
});

test("builds paragraphs at sentence ends once long enough, with the start time", () => {
  const sentence = (n: number): string => `${Array.from({ length: n - 1 }, () => "woord").join(" ")} einde.`;
  const segments: Segment[] = [
    { from: 0, to: 5000, text: sentence(40) },
    { from: 5000, to: 10000, text: sentence(40) },
    { from: 61_000, to: 65_000, text: "Nieuwe gedachte." }
  ];
  const text = formatParagraphs(segments);
  const paragraphs = text.split("\n\n");
  assert.equal(paragraphs.length, 2);
  assert.ok(paragraphs[0].startsWith("[00:00] woord"));
  assert.equal(paragraphs[1], "[01:01] Nieuwe gedachte.");
  // Nobody stops talking: still cut, at a segment boundary.
  const endless = Array.from({ length: 10 }, (_, i) => ({ from: i * 1000, to: i * 1000 + 1000, text: Array(20).fill("en").join(" ") }));
  assert.equal(formatParagraphs(endless).split("\n\n").length, 2);
});

test("wraps long subtitles into two balanced lines", () => {
  assert.equal(wrapSubtitle("Korte zin."), "Korte zin.");
  assert.equal(
    wrapSubtitle("mensen en van gemeenschappen. Dus is het normatief. Het normeert hoe onze samenleving"),
    "mensen en van gemeenschappen. Dus is het\nnormatief. Het normeert hoe onze samenleving"
  );
  // No split fits in 42: the longest line is kept as short as possible.
  assert.equal(
    wrapSubtitle("filosoof, denker over ethiek en over moraalfilosofie, hij heeft de term normatieve"),
    "filosoof, denker over ethiek en over\nmoraalfilosofie, hij heeft de term normatieve"
  );
});

test("writes SubRip cues that never overlap and last at least a second", () => {
  const srt = formatSrt([
    { from: 1190, to: 9410, text: "Eerste stuk." },
    { from: 9410, to: 9600, text: "Kort." },
    { from: 9900, to: 3_725_004, text: "Lang." }
  ]);
  assert.equal(srt, [
    "1\n00:00:01,190 --> 00:00:09,410\nEerste stuk.\n",
    "2\n00:00:09,410 --> 00:00:09,900\nKort.\n",
    "3\n00:00:09,900 --> 01:02:05,004\nLang.\n"
  ].join("\n"));
});

test("starts sentences with a capital, also across segments", () => {
  assert.deepEqual(capitalizeSentences(["van activiteit. leren handelen.", "écht waar? ja, dat", "is zo."]), ["van activiteit. Leren handelen.", "Écht waar? Ja, dat", "is zo."]);
  for (const line of ["dat is bv. de les", "o.a. de docent", "prof. dr. janssens", "punt 3. de rest", "en toen... ging het", "laat. 's avonds", "een telefoon. iPhone dus"]) {
    assert.deepEqual(capitalizeSentences([line]), [line]);
  }
});

test("a term at the start of a segment keeps no capital in the middle of a sentence", () => {
  const { segments } = cleanSegments([
    { from: 0, to: 1000, text: "Dan nemen we de" },
    { from: 1000, to: 2000, text: "Nudge-functie erbij." },
    { from: 2000, to: 3000, text: "Nudge-functie dus." }
  ], "nutsfunctie");
  assert.deepEqual(segments.map((segment) => segment.text), ["Dan nemen we de", "nutsfunctie erbij.", "Nutsfunctie dus."]);
});

test("corrects a term that is split over two segments", () => {
  const { segments, termCorrections } = cleanSegments([
    { from: 0, to: 1000, text: "We nemen de nut" },
    { from: 1000, to: 2000, text: "functie en polisy" },
    { from: 2000, to: 3000, text: "iteration" },
    { from: 3000, to: 4000, text: "samen. Het nut." },
    { from: 4000, to: 5000, text: "Functie is iets anders." }
  ], "nutsfunctie, policy iteration");
  assert.equal(termCorrections, 2);
  assert.deepEqual(segments, [
    { from: 0, to: 1000, text: "We nemen de nutsfunctie" },
    { from: 1000, to: 2000, text: "en policy iteration" },
    { from: 3000, to: 4000, text: "samen. Het nut." },
    { from: 4000, to: 5000, text: "Functie is iets anders." }
  ]);
});
