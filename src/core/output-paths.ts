import { existsSync } from "node:fs";
import { join, parse, resolve } from "node:path";

/**
 * Reserves unique output paths (MP4 by default, .txt for transcripts) for concurrent jobs.
 * On Windows, reservation keys are case-insensitive.
 */
export class OutputPathAllocator {
  private readonly reserved = new Set<string>();

  key(filePath: string): string {
    return resolve(filePath).replaceAll("/", "\\").toLowerCase();
  }

  isReserved(filePath: string): boolean {
    return this.reserved.has(this.key(filePath));
  }

  release(filePath: string): void {
    this.reserved.delete(this.key(filePath));
  }

  clear(): void {
    this.reserved.clear();
  }

  /**
   * Reserve a unique sibling output path for an input file.
   * Skips names that are reserved or already present on disk.
   */
  reserveFromInput(inputPath: string, outputDirectory?: string, extension = ".mp4"): string {
    const parsed = parse(inputPath);
    const directory = outputDirectory ?? parsed.dir;
    for (let index = 0; index <= 10_000; index++) {
      const fileName = index === 0 ? `${parsed.name}${extension}` : `${parsed.name} (${index})${extension}`;
      const candidate = join(directory, fileName);
      const reservationKey = this.key(candidate);
      if (this.reserved.has(reservationKey)) continue;
      if (existsSync(candidate)) continue;
      this.reserved.add(reservationKey);
      return candidate;
    }
    throw new Error(`Kon geen unieke uitvoernaam vinden in "${directory}".`);
  }

  /**
   * Reserve sibling outputs that share one name ("les.txt" + "les.srt"), so players find the
   * subtitles next to the text. Returns the paths in the order of `extensions`.
   */
  reserveSetFromInput(inputPath: string, outputDirectory: string | undefined, extensions: string[]): string[] {
    const parsed = parse(inputPath);
    const directory = outputDirectory ?? parsed.dir;
    for (let index = 0; index <= 10_000; index++) {
      const base = index === 0 ? parsed.name : `${parsed.name} (${index})`;
      const candidates = extensions.map((extension) => join(directory, `${base}${extension}`));
      if (candidates.some((candidate) => this.reserved.has(this.key(candidate)) || existsSync(candidate))) continue;
      for (const candidate of candidates) this.reserved.add(this.key(candidate));
      return candidates;
    }
    throw new Error(`Kon geen unieke uitvoernaam vinden in "${directory}".`);
  }

  /** Re-check a set just before writing: if any name got taken on disk, pick a new free set. */
  ensureSetStillAvailable(reservedPaths: string[], inputPath: string, outputDirectory: string | undefined, extensions: string[]): string[] {
    if (reservedPaths.every((path) => this.reserved.has(this.key(path)) && !existsSync(path))) return reservedPaths;
    for (const path of reservedPaths) this.release(path);
    return this.reserveSetFromInput(inputPath, outputDirectory, extensions);
  }

  /**
   * Re-check just before the final move. If the reserved path became occupied
   * by something else on disk, release it and reserve a new free name.
   */
  ensureStillAvailable(reservedPath: string, inputPath: string, outputDirectory?: string, extension = ".mp4"): string {
    const reservationKey = this.key(reservedPath);
    if (!this.reserved.has(reservationKey)) {
      return this.reserveFromInput(inputPath, outputDirectory, extension);
    }
    if (!existsSync(reservedPath)) return reservedPath;
    this.reserved.delete(reservationKey);
    return this.reserveFromInput(inputPath, outputDirectory, extension);
  }
}

/** Pure helper for tests: next candidate names following the app convention. */
export function candidateOutputNames(baseName: string, count: number): string[] {
  const names: string[] = [];
  for (let index = 0; index < count; index++) {
    names.push(index === 0 ? `${baseName}.mp4` : `${baseName} (${index}).mp4`);
  }
  return names;
}
