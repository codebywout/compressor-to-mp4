import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { downloadVerified, isWhisperModelId, WHISPER_BUILD, WHISPER_CUDA_BUILD, WHISPER_MODELS, WhisperProvider } from "../src/core/whisper-provider";

function fakeFetch(chunks: Buffer[], status = 200, delayMs = 0): typeof fetch {
  return (async (_url: string | URL | Request, init?: RequestInit) => {
    const signal = init?.signal;
    const body = new ReadableStream<Uint8Array>({
      async start(controller) {
        for (const chunk of chunks) {
          if (delayMs) await new Promise((resolve) => setTimeout(resolve, delayMs));
          if (signal?.aborted) {
            controller.error(new Error("aborted"));
            return;
          }
          controller.enqueue(new Uint8Array(chunk));
        }
        controller.close();
      }
    });
    return new Response(body, { status });
  }) as typeof fetch;
}

function sha256(data: Buffer): string {
  return createHash("sha256").update(data).digest("hex");
}

function withDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "vc-whisper-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

test("downloadVerified streams to disk and reports progress", () => withDir(async (dir) => {
  const data = Buffer.from("hello whisper model");
  const destination = join(dir, "model.bin");
  const seen: number[] = [];
  await downloadVerified({
    url: "https://example.invalid/model.bin",
    destination,
    sha256: sha256(data),
    expectedBytes: data.length,
    onBytes: (received) => seen.push(received),
    fetchImpl: fakeFetch([data.subarray(0, 5), data.subarray(5)])
  });
  assert.deepEqual(readFileSync(destination), data);
  assert.deepEqual(seen, [5, data.length]);
  assert.equal(existsSync(`${destination}.partial`), false);
}));

test("downloadVerified rejects a wrong checksum and leaves no file", () => withDir(async (dir) => {
  const data = Buffer.from("tampered");
  const destination = join(dir, "model.bin");
  await assert.rejects(downloadVerified({
    url: "x", destination, sha256: "0".repeat(64), expectedBytes: data.length, fetchImpl: fakeFetch([data])
  }), /Checksumcontrole/);
  assert.equal(existsSync(destination), false);
  assert.equal(existsSync(`${destination}.partial`), false);
}));

test("downloadVerified rejects short, oversized and failed downloads", () => withDir(async (dir) => {
  const data = Buffer.from("abcdef");
  const destination = join(dir, "model.bin");
  await assert.rejects(downloadVerified({
    url: "x", destination, sha256: sha256(data), expectedBytes: data.length + 4, fetchImpl: fakeFetch([data])
  }), /onvolledig/);
  await assert.rejects(downloadVerified({
    url: "x", destination, sha256: sha256(data), expectedBytes: 3, fetchImpl: fakeFetch([data])
  }), /groter dan verwacht/);
  await assert.rejects(downloadVerified({
    url: "x", destination, sha256: sha256(data), expectedBytes: data.length, fetchImpl: fakeFetch([], 404)
  }), /HTTP 404/);
  assert.equal(existsSync(destination), false);
}));

test("downloadVerified aborts a stalled download", () => withDir(async (dir) => {
  const data = Buffer.from("slow");
  await assert.rejects(downloadVerified({
    url: "x",
    destination: join(dir, "model.bin"),
    sha256: sha256(data),
    expectedBytes: data.length * 2,
    idleTimeoutMs: 30,
    fetchImpl: fakeFetch([data, data], 200, 120)
  }), /te lang geen data|timeout/);
}));

test("model ids are validated against the pinned list", () => {
  assert.equal(isWhisperModelId("small"), true);
  assert.equal(isWhisperModelId("large-v3-turbo"), true);
  assert.equal(isWhisperModelId("toString"), false);
  assert.equal(isWhisperModelId("medium"), false);
  for (const model of Object.values(WHISPER_MODELS)) {
    assert.match(model.sha256, /^[0-9a-f]{64}$/);
    assert.ok(model.url.endsWith(model.file));
  }
});

test("CPU and NVIDIA builds are pinned to the same release in separate folders", () => {
  assert.equal(WHISPER_BUILD.tag, WHISPER_CUDA_BUILD.tag);
  assert.notEqual(WHISPER_BUILD.folder, WHISPER_CUDA_BUILD.folder);
  for (const build of [WHISPER_BUILD, WHISPER_CUDA_BUILD]) {
    assert.match(build.sha256, /^[0-9a-f]{64}$/);
    assert.ok(build.url.includes(`/download/${build.tag}/`));
  }
});

test("an empty install reports missing and refuses to build a runtime", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vc-whisper-"));
  try {
    const provider = new WhisperProvider(dir, async () => "NVIDIA GeForce RTX 4060 Laptop GPU");
    const status = await provider.detect();
    assert.equal(status.state, "missing");
    assert.equal(status.binary, false);
    assert.equal(status.cuda, false);
    assert.equal(status.nvidiaGpu, "NVIDIA GeForce RTX 4060 Laptop GPU");
    assert.equal(typeof provider.runtimeFor("small"), "string");
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test("asking for the NVIDIA build without an NVIDIA card fails before downloading", async () => {
  const dir = mkdtempSync(join(tmpdir(), "vc-whisper-"));
  try {
    const provider = new WhisperProvider(dir, async () => null);
    await assert.rejects(provider.install("small", () => undefined, { cuda: true }), /geen NVIDIA-videokaart/);
    assert.equal(existsSync(join(dir, "bin")), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
