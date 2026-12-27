import assert from "node:assert/strict";
import test from "node:test";
import { cleanTranscript, collapseRepeats, countWords, explainFailure, parseDetectedLanguage, parseWhisperProgress, usedCudaDevice, whisperArguments } from "../src/core/transcriber";

test("parses the last whisper progress value and clamps it to 0-100", () => {
  assert.equal(parseWhisperProgress("whisper_print_progress_callback: progress =  15%\n"), 15);
  assert.equal(parseWhisperProgress("progress = 10%\nprogress = 40%\n"), 40);
  // Short clips make whisper.cpp report more than 100%.
  assert.equal(parseWhisperProgress("whisper_print_progress_callback: progress = 255%"), 100);
  assert.equal(parseWhisperProgress("whisper_init_from_file: loading model"), null);
});

test("reads the auto-detected language", () => {
  assert.equal(parseDetectedLanguage("whisper_full_with_state: auto-detected language: nl (p = 0.98)"), "nl");
  assert.equal(parseDetectedLanguage("no language line"), null);
});

test("cleans whisper text output and counts words", () => {
  const text = cleanTranscript("﻿ Hallo allemaal.\r\n\r\n  Dit is een test.  \n");
  assert.equal(text, "Hallo allemaal.\nDit is een test.");
  assert.equal(countWords(text), 6);
  assert.equal(cleanTranscript(" \n \n"), "");
  assert.equal(countWords(""), 0);
});

test("explains common failures in Dutch", () => {
  assert.match(explainFailure("Spraakherkenning is mislukt", 1, "whisper_init: failed to load model"), /spraakmodel kon niet worden geladen/);
  assert.match(explainFailure("FFmpeg", 1, "Stream map '0:a:0' matches no streams."), /geen geluidsspoor/);
  assert.match(explainFailure("Spraakherkenning is mislukt", 3, "a\nb\nlast line"), /exitcode 3\). a b last line/);
});

test("recognises whether whisper really ran on the NVIDIA GPU", () => {
  assert.equal(usedCudaDevice("whisper_model_load:        CUDA0 total size =   573.45 MB"), true);
  assert.equal(usedCudaDevice("whisper_backend_init_gpu: device 0: CUDA0 (type: 1)"), true);
  // CUDA build without a usable GPU silently falls back to the CPU backend.
  assert.equal(usedCudaDevice("whisper_backend_init_gpu: device 0: CPU (type: 0)\nload_backend: loaded CPU backend"), false);
});

test("collapses Whisper repetition loops but keeps normal repetition", () => {
  assert.equal(
    collapseRepeats("vandaar natuurlijk dat in ons dat in ons dat in ons dat in ons dat in ons dat"),
    "vandaar natuurlijk dat in ons dat"
  );
  assert.equal(
    collapseRepeats("En dat geeft aanleiding tot het volgende algoritme. En dat geeft aanleiding tot het volgende algoritme. En dat geeft aanleiding tot het volgende algoritme."),
    "En dat geeft aanleiding tot het volgende algoritme."
  );
  assert.equal(collapseRepeats("de maximale fout fout die gemaakt wordt gemaakt wordt gemaakt wordt gemaakt wordt."), "de maximale fout fout die gemaakt wordt.");
  // Speech, not loops: two repeats, short "ja ja ja", and ordinary sentences stay as they are.
  assert.equal(collapseRepeats("naar boven, naar onder, naar boven, naar onder"), "naar boven, naar onder, naar boven, naar onder");
  assert.equal(collapseRepeats("ja ja ja dat klopt"), "ja ja ja dat klopt");
  assert.equal(collapseRepeats("Dus die delta wat we daar willen gaan berekenen."), "Dus die delta wat we daar willen gaan berekenen.");
});

test("collapses loops that run across Whisper's segment lines", () => {
  const line = "En dan kan je dus de utility uit gaan halen.";
  assert.equal(cleanTranscript(`Intro.\n${line}\n${line}\n${line}\n${line}\nEinde.`), `Intro.\n${line}\nEinde.`);
  assert.equal(
    cleanTranscript("En vandaar natuurlijk dat in ons\ndat in ons dat in ons dat\nin ons dat in ons dat in ons\nen je gaat dus die updates doen."),
    "En vandaar natuurlijk dat in ons\nen je gaat dus die updates doen."
  );
  // Two copies of a line are left alone.
  assert.equal(cleanTranscript(`${line}\n${line}`), `${line}\n${line}`);
});

test("never runs whisper without timestamps: -nt drops speech", () => {
  const args = whisperArguments({ modelPath: "m.bin", threads: 4, vadModelPath: "vad.bin" }, "a.wav", "out", "nl");
  assert.ok(!args.includes("-nt") && !args.includes("--no-timestamps"));
  assert.equal(args[args.indexOf("-mc") + 1], "0");
  assert.deepEqual(args.slice(-5), ["--vad", "-vm", "vad.bin", "-vp", "200"]);
  assert.ok(!whisperArguments({ modelPath: "m.bin", threads: 4, vadModelPath: null }, "a.wav", "out", "nl").includes("-vp"));
});
