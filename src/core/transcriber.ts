import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { OutputPathAllocator } from "./output-paths";
import { ManagedProcess } from "./process";
import { cleanSegments, formatParagraphs, formatSrt, parseWhisperJson } from "./transcript-format";
import { WhisperRuntime } from "./whisper-provider";
import { CompressionProgress, CompressionResult, CompressionSettings, VideoMetadata } from "../shared/types";

type ProgressCallback = (progress: CompressionProgress) => void;

export interface TranscribeOptions {
  outputAllocator?: OutputPathAllocator;
  outputDirectory?: string;
}

/** Share of the bar used by audio extraction; whisper itself takes the rest. */
const EXTRACT_SHARE = 8;
const CANCELLED = "Transcriptie geannuleerd.";
/** Longest segment in characters: two subtitle lines of about 42. */
const SEGMENT_CHARS = 84;

export { cleanTranscript, collapseRepeats } from "./transcript-format";

/** Last `progress = N%` line in a whisper-cli stderr chunk, clamped (whisper can report >100 on short clips). */
export function parseWhisperProgress(text: string): number | null {
  const matches = [...text.matchAll(/progress\s*=\s*(\d+)\s*%/g)];
  if (!matches.length) return null;
  return Math.max(0, Math.min(100, Number(matches[matches.length - 1][1])));
}

/** True when whisper actually put the model on the NVIDIA GPU (the CUDA build silently uses the CPU otherwise). */
export function usedCudaDevice(log: string): boolean {
  return /CUDA0 total size|device \d+: CUDA\d/i.test(log);
}

export function parseDetectedLanguage(text: string): string | null {
  return /auto-detected language:\s*([a-z]{2,3})\b/i.exec(text)?.[1]?.toLowerCase() ?? null;
}

export function countWords(text: string): number {
  return text.split(/\s+/).filter(Boolean).length;
}

/**
 * Arguments for whisper-cli. Never add -nt (no timestamps): it also changes the decoding. Whisper
 * then steps through fixed 30 s blocks and drops speech around their edges. Measured on Dutch
 * reference recordings (FLEURS, 2728 words): 23% word errors with -nt, 6% without.
 */
export function whisperArguments(
  whisper: Pick<WhisperRuntime, "modelPath" | "threads" | "vadModelPath">, wavPath: string, outputBase: string, language: string
): string[] {
  return [
    "-m", whisper.modelPath, "-f", wavPath, "-l", language, "-t", String(whisper.threads),
    // JSON keeps the times; -ml/-sow cut it into subtitle-sized pieces at word boundaries
    // (the recognised text itself is the same).
    "-oj", "-of", outputBase, "-pp", "-ml", String(SEGMENT_CHARS), "-sow",
    // Do not feed earlier text back as context: that is what turns one repeat into an endless loop.
    "-mc", "0",
    // Skip silence (pauses between slides), where Whisper invents and repeats text. 200 ms of
    // padding (default 30) keeps soft word starts and ends: 23% -> 20% errors in a reverberant room.
    ...(whisper.vadModelPath ? ["--vad", "-vm", whisper.vadModelPath, "-vp", "200"] : [])
  ];
}

export class Transcriber {
  private activeProcess: ManagedProcess | null = null;
  private cancelled = false;

  cancel(): void {
    this.cancelled = true;
    this.activeProcess?.cancel();
  }

  async transcribe(
    ffmpegPath: string,
    whisper: WhisperRuntime,
    inputPath: string,
    metadata: VideoMetadata,
    settings: CompressionSettings,
    onProgress: ProgressCallback,
    options: TranscribeOptions = {}
  ): Promise<CompressionResult> {
    if (!existsSync(inputPath)) throw new Error("Het invoerbestand bestaat niet meer.");
    if (!metadata.audioCodec) throw new Error("Dit bestand heeft geen geluidsspoor om te transcriberen.");
    this.cancelled = false;
    const startedAt = Date.now();
    const allocator = options.outputAllocator ?? new OutputPathAllocator();
    const extensions = settings.transcriptSubtitles === false ? [".txt"] : [".txt", ".srt"];
    let reservedPaths = allocator.reserveSetFromInput(inputPath, options.outputDirectory, extensions);
    const workDir = mkdtempSync(join(tmpdir(), "vc-work-"));
    const wavPath = join(workDir, "audio.wav");
    const outputBase = join(workDir, "transcript");
    const language = settings.transcriptLanguage ?? "auto";
    let label = whisper.accelerator === "cuda" ? `Whisper (${whisper.modelLabel} · NVIDIA)` : `Whisper (${whisper.modelLabel})`;
    let fellBackToCpu = false;
    const emit = (progress: Omit<CompressionProgress, "encoderLabel">): void => onProgress({ ...progress, encoderLabel: label });

    try {
      emit({ status: "encoding", percent: 0, speed: "", etaSeconds: null, bitrate: "", message: "Geluid wordt uit de video gehaald" });
      await this.extractAudio(ffmpegPath, inputPath, wavPath, metadata.duration, emit);
      if (this.cancelled) throw new Error(CANCELLED);

      emit({ status: "encoding", percent: EXTRACT_SHARE, speed: "", etaSeconds: null, bitrate: "", message: `Spraak wordt herkend (${whisper.modelLabel.toLowerCase()})` });
      const whisperStarted = Date.now();
      let log: string;
      try {
        log = await this.runWhisper(whisper.cliPath, whisper, wavPath, outputBase, language, metadata.duration, Date.now(), emit);
      } catch (error) {
        if (this.cancelled || !whisper.fallbackCliPath) throw error;
        // NVIDIA build failed (driver, VRAM): same file again on the processor.
        console.warn(`[Transcriber] NVIDIA-versie mislukt, terugval op processor: ${(error as Error).message}`);
        fellBackToCpu = true;
        label = `Whisper (${whisper.modelLabel})`;
        rmSync(`${outputBase}.json`, { force: true });
        emit({ status: "encoding", percent: EXTRACT_SHARE, speed: "", etaSeconds: null, bitrate: "", message: "NVIDIA-versnelling mislukt; verder op de processor" });
        log = await this.runWhisper(whisper.fallbackCliPath, whisper, wavPath, outputBase, language, metadata.duration, Date.now(), emit);
      }
      if (this.cancelled) throw new Error(CANCELLED);
      if (whisper.accelerator === "cuda" && !fellBackToCpu && !usedCudaDevice(log)) label = `Whisper (${whisper.modelLabel})`;

      const rawPath = `${outputBase}.json`;
      if (!existsSync(rawPath)) throw new Error("Whisper heeft geen tekstbestand gemaakt.");
      const { segments, termCorrections } = cleanSegments(parseWhisperJson(readFileSync(rawPath, "utf8")), settings.transcriptTerms);
      if (!segments.length) throw new Error("Er is geen spraak herkend in dit bestand.");
      const text = formatParagraphs(segments);

      emit({ status: "encoding", percent: 99, speed: "", etaSeconds: null, bitrate: "", message: "Tekst wordt naast het bronbestand opgeslagen" });
      reservedPaths = allocator.ensureSetStillAvailable(reservedPaths, inputPath, options.outputDirectory, extensions);
      const [textPath, subtitlePath] = reservedPaths;
      // "wx": never overwrite a file that appeared in the meantime.
      writeFileSync(textPath, `${text}\n`, { encoding: "utf8", flag: "wx" });
      if (subtitlePath) writeFileSync(subtitlePath, formatSrt(segments), { encoding: "utf8", flag: "wx" });
      const totalMs = Date.now() - startedAt;
      return {
        inputPath,
        outputPath: textPath,
        subtitlePath,
        originalBytes: statSync(inputPath).size,
        outputBytes: statSync(textPath).size,
        duration: metadata.duration,
        videoBitrateKbps: 0,
        settings: { ...settings, transcriptLanguage: language },
        metadata,
        wordCount: segments.reduce((sum, segment) => sum + countWords(segment.text), 0),
        detectedLanguage: language === "auto" ? parseDetectedLanguage(log) ?? undefined : language,
        termCorrections,
        performance: {
          encoderId: "whisper-cpp",
          encoderLabel: label,
          preset: "",
          preference: label.includes("NVIDIA") ? "nvidia" : "cpu",
          fellBackToCpu,
          attempts: 1,
          encodingMs: Date.now() - whisperStarted,
          moveMs: 0,
          totalMs,
          averageFps: null
        }
      };
    } catch (error) {
      const message = error instanceof Error ? error.message : String(error);
      if (/EPERM|EACCES|permission denied/i.test(message)) {
        throw new Error(`Geen schrijfrechten voor "${reservedPaths[0]}". Sluit het bestand als het open staat.`);
      }
      throw error instanceof Error ? error : new Error(message);
    } finally {
      for (const path of reservedPaths) allocator.release(path);
      this.activeProcess = null;
      try {
        rmSync(workDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
      } catch (error) {
        console.warn(`[Transcriber] Tijdelijke werkmap kon niet worden verwijderd: ${workDir}`, error);
      }
    }
  }

  private extractAudio(ffmpegPath: string, inputPath: string, wavPath: string, duration: number, emit: ProgressCallback): Promise<void> {
    // whisper.cpp expects 16 kHz mono 16-bit PCM.
    const args = [
      "-progress", "pipe:1", "-nostats", "-hide_banner", "-y",
      "-i", inputPath, "-map", "0:a:0", "-vn", "-ac", "1", "-ar", "16000", "-c:a", "pcm_s16le", wavPath
    ];
    let buffer = "";
    return this.run(ffmpegPath, args, (text) => {
      buffer += text;
      const lines = buffer.split(/\r?\n/);
      buffer = lines.pop() ?? "";
      for (const line of lines) {
        const time = /^out_time_ms=(\d+)/.exec(line);
        if (!time || duration <= 0) continue;
        const ratio = Math.min(1, Number(time[1]) / 1_000_000 / duration);
        emit({ status: "encoding", percent: Math.round(ratio * EXTRACT_SHARE), speed: "", etaSeconds: null, bitrate: "", message: "Geluid wordt uit de video gehaald" });
      }
    }, () => undefined, "FFmpeg kon het geluid niet uit de video halen");
  }

  private async runWhisper(
    cliPath: string, whisper: WhisperRuntime, wavPath: string, outputBase: string, language: string,
    duration: number, startedAt: number, emit: ProgressCallback
  ): Promise<string> {
    const args = whisperArguments(whisper, wavPath, outputBase, language);
    // Keep the start (device and language lines) and the end (errors); long runs print a lot in between.
    let head = "";
    let tail = "";
    let lastPercent = -1;
    await this.run(cliPath, args, () => undefined, (text) => {
      if (head.length < 12_000) head += text;
      else tail = (tail + text).slice(-8_000);
      const percent = parseWhisperProgress(text);
      if (percent === null || percent === lastPercent) return;
      lastPercent = percent;
      const elapsed = (Date.now() - startedAt) / 1000;
      const factor = percent > 0 && elapsed > 0 ? (duration * percent / 100) / elapsed : 0;
      const etaSeconds = percent >= 3 && percent < 100 ? elapsed * (100 - percent) / percent : null;
      emit({
        status: "encoding",
        percent: Math.min(98, Math.round(EXTRACT_SHARE + percent * (98 - EXTRACT_SHARE) / 100)),
        speed: factor > 0 ? `${factor.toFixed(1)}x` : "",
        etaSeconds,
        bitrate: "",
        message: `Spraak wordt herkend (${whisper.modelLabel.toLowerCase()})`
      });
    }, "Spraakherkenning is mislukt");
    return `${head}\n${tail}`;
  }

  private run(
    command: string, args: string[], onStdout: (text: string) => void, onStderr: (text: string) => void, failure: string
  ): Promise<void> {
    return new Promise((resolve, reject) => {
      if (this.cancelled) return reject(new Error(CANCELLED));
      const process = new ManagedProcess(command, args);
      this.activeProcess = process;
      let tail = "";
      process.on("stdout", onStdout);
      process.on("stderr", (text: string) => {
        tail = (tail + text).slice(-4000);
        onStderr(text);
      });
      process.on("error", (error: Error) => reject(new Error(`${failure}: ${error.message}`)));
      process.on("close", (code: number | null) => {
        if (this.cancelled) reject(new Error(CANCELLED));
        else if (code === 0) resolve();
        else reject(new Error(explainFailure(failure, code, tail)));
      });
    });
  }
}

export function explainFailure(failure: string, code: number | null, tail: string): string {
  if (/failed to (load|initialize).*model|invalid model|bad magic/i.test(tail)) {
    return "Het spraakmodel kon niet worden geladen. Installeer de spraakherkenning opnieuw via Instellingen.";
  }
  if (/does not contain any stream|matches no streams|Stream map '0:a:0'/i.test(tail)) {
    return "Dit bestand heeft geen geluidsspoor om te transcriberen.";
  }
  const lastLines = tail.split(/\r?\n/).map((line) => line.trim()).filter(Boolean).slice(-3).join(" ");
  return `${failure} (exitcode ${code}). ${lastLines}`.trim();
}
