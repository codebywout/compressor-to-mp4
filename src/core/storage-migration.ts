import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { dirname, join, resolve, sep } from "node:path";

/**
 * Up to 1.4.2 the app kept downloads next to VideoCompressor.exe. An NSIS update replaces that
 * whole folder, so FFmpeg (and its saved location in ffmpeg.json) and speech recognition were
 * lost on every update. They now live in userData; these helpers move an old copy over once.
 *
 * Both return the folder to use: the new one, or the old one when moving failed (different drive,
 * file in use), so nothing has to be downloaded again.
 */

function samePath(a: string, b: string): boolean {
  return resolve(a).toLowerCase() === resolve(b).toLowerCase();
}

function log(message: string): void {
  console.log(`[Storage] ${message}`);
}

/** Moves `legacy` to `target` when only the old one exists. */
export function migrateFolder(legacy: string, target: string): string {
  if (samePath(legacy, target) || existsSync(target) || !existsSync(legacy)) return target;
  try {
    // userData may not exist yet on a first start.
    mkdirSync(dirname(target), { recursive: true });
    renameSync(legacy, target);
    log(`Verhuisd: ${legacy} -> ${target}`);
    return target;
  } catch (error) {
    log(`Kon ${legacy} niet verhuizen, die map blijft in gebruik: ${(error as Error).message}`);
    return legacy;
  }
}

/**
 * FFmpeg uses one root for both the downloaded `ffmpeg/` folder and `ffmpeg.json`. The json holds an
 * absolute path, which is rewritten when it pointed into the old `ffmpeg/` folder. A location the user
 * picked elsewhere (or WinGet) is kept as it is.
 */
export function migrateFfmpegStorage(legacyRoot: string, targetRoot: string): string {
  if (samePath(legacyRoot, targetRoot)) return targetRoot;
  const legacyDir = join(legacyRoot, "ffmpeg");
  const targetDir = join(targetRoot, "ffmpeg");
  const legacyJson = join(legacyRoot, "ffmpeg.json");
  const targetJson = join(targetRoot, "ffmpeg.json");
  if (existsSync(legacyDir) && !existsSync(targetDir)) {
    if (migrateFolder(legacyDir, targetDir) !== targetDir) return legacyRoot;
  }
  if (existsSync(legacyJson) && !existsSync(targetJson)) {
    try {
      mkdirSync(targetRoot, { recursive: true });
      renameSync(legacyJson, targetJson);
    } catch (error) {
      log(`Kon ffmpeg.json niet verhuizen: ${(error as Error).message}`);
    }
  }
  // The installer may have moved the files already (before the old version was removed); the
  // saved path still points at the old place either way.
  if (existsSync(targetJson)) {
    try {
      const config = JSON.parse(readFileSync(targetJson, "utf8")) as { binDirectory?: unknown };
      const saved = typeof config.binDirectory === "string" ? resolve(config.binDirectory) : null;
      const oldPrefix = resolve(legacyDir);
      if (saved && (saved.toLowerCase() === oldPrefix.toLowerCase() || saved.toLowerCase().startsWith(`${oldPrefix.toLowerCase()}${sep}`))) {
        const moved = join(targetDir, saved.slice(oldPrefix.length));
        writeFileSync(targetJson, JSON.stringify({ ...config, binDirectory: moved }, null, 2), "utf8");
        log(`FFmpeg-locatie bijgewerkt: ${saved} -> ${moved}`);
      }
    } catch {
      // Unreadable config: detection falls back to PATH/WinGet and the install button.
    }
  }
  // Folder present but no saved location (json lost or not moved): point it at the downloaded copy.
  if (existsSync(targetDir) && !existsSync(targetJson)) {
    const bin = findFfmpegBin(targetDir);
    if (bin) {
      writeFileSync(targetJson, JSON.stringify({ binDirectory: bin }, null, 2), "utf8");
      log(`FFmpeg-locatie hersteld: ${bin}`);
    }
  }
  return targetRoot;
}

function findFfmpegBin(root: string, depth = 0): string | null {
  if (existsSync(join(root, "ffmpeg.exe")) && existsSync(join(root, "ffprobe.exe"))) return root;
  if (depth >= 3) return null;
  try {
    for (const entry of readdirSync(root, { withFileTypes: true })) {
      if (!entry.isDirectory()) continue;
      const found = findFfmpegBin(join(root, entry.name), depth + 1);
      if (found) return found;
    }
  } catch {
    // unreadable folder: nothing to restore
  }
  return null;
}
