import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { migrateFfmpegStorage, migrateFolder } from "../src/core/storage-migration";

function setup(): { root: string; install: string; data: string; done: () => void } {
  const root = mkdtempSync(join(tmpdir(), "vc-migrate-"));
  const install = join(root, "Programs", "VideoCompressor");
  const data = join(root, "Roaming", "video-compressor");
  mkdirSync(install, { recursive: true });
  return { root, install, data, done: () => rmSync(root, { recursive: true, force: true }) };
}

function fakeFfmpeg(dir: string): string {
  const bin = join(dir, "ffmpeg", "ffmpeg-9.0.2-full_build-shared", "bin");
  mkdirSync(bin, { recursive: true });
  writeFileSync(join(bin, "ffmpeg.exe"), "");
  writeFileSync(join(bin, "ffprobe.exe"), "");
  return bin;
}

function savedPath(dir: string): string {
  return (JSON.parse(readFileSync(join(dir, "ffmpeg.json"), "utf8")) as { binDirectory: string }).binDirectory;
}

test("moves a downloaded FFmpeg and rewrites the saved path", () => {
  const { install, data, done } = setup();
  try {
    const oldBin = fakeFfmpeg(install);
    writeFileSync(join(install, "ffmpeg.json"), JSON.stringify({ binDirectory: oldBin }));
    assert.equal(migrateFfmpegStorage(install, data), data);
    assert.equal(existsSync(join(install, "ffmpeg")), false);
    assert.equal(savedPath(data), join(data, "ffmpeg", "ffmpeg-9.0.2-full_build-shared", "bin"));
    assert.ok(existsSync(join(savedPath(data), "ffmpeg.exe")));
  } finally { done(); }
});

test("keeps a location the user picked elsewhere", () => {
  const { install, data, done } = setup();
  try {
    writeFileSync(join(install, "ffmpeg.json"), JSON.stringify({ binDirectory: "D:\\Tools\\ffmpeg\\bin" }));
    migrateFfmpegStorage(install, data);
    assert.equal(savedPath(data), "D:\\Tools\\ffmpeg\\bin");
  } finally { done(); }
});

test("fixes the path when the installer already moved the files", () => {
  const { install, data, done } = setup();
  try {
    const oldBin = join(install, "ffmpeg", "ffmpeg-9.0.2-full_build-shared", "bin");
    fakeFfmpeg(data);
    writeFileSync(join(data, "ffmpeg.json"), JSON.stringify({ binDirectory: oldBin }));
    migrateFfmpegStorage(install, data);
    assert.equal(savedPath(data), join(data, "ffmpeg", "ffmpeg-9.0.2-full_build-shared", "bin"));
  } finally { done(); }
});

test("restores a lost ffmpeg.json from the downloaded folder", () => {
  const { install, data, done } = setup();
  try {
    fakeFfmpeg(data);
    migrateFfmpegStorage(install, data);
    assert.equal(savedPath(data), join(data, "ffmpeg", "ffmpeg-9.0.2-full_build-shared", "bin"));
  } finally { done(); }
});

test("does nothing when there is nothing to move, and never overwrites the new copy", () => {
  const { install, data, done } = setup();
  try {
    assert.equal(migrateFfmpegStorage(install, data), data);
    assert.equal(existsSync(data), false);
    mkdirSync(join(install, "whisper"));
    writeFileSync(join(install, "whisper", "old.bin"), "old");
    mkdirSync(join(data, "whisper"), { recursive: true });
    writeFileSync(join(data, "whisper", "new.bin"), "new");
    assert.equal(migrateFolder(join(install, "whisper"), join(data, "whisper")), join(data, "whisper"));
    assert.equal(existsSync(join(data, "whisper", "old.bin")), false);
  } finally { done(); }
});

test("moves the speech recognition folder", () => {
  const { install, data, done } = setup();
  try {
    mkdirSync(join(install, "whisper", "models"), { recursive: true });
    writeFileSync(join(install, "whisper", "models", "m.bin"), "model");
    mkdirSync(data, { recursive: true });
    assert.equal(migrateFolder(join(install, "whisper"), join(data, "whisper")), join(data, "whisper"));
    assert.equal(readFileSync(join(data, "whisper", "models", "m.bin"), "utf8"), "model");
  } finally { done(); }
});
