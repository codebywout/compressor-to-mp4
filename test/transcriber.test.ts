import assert from "node:assert/strict";
import test from "node:test";
import { cleanTranscript, countWords, explainFailure, parseDetectedLanguage, parseWhisperProgress, usedCudaDevice } from "../src/core/transcriber";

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
