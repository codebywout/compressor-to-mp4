import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createWriteStream, existsSync, mkdirSync, renameSync, rmSync, statSync, WriteStream } from "node:fs";
import { once } from "node:events";
import { readdir } from "node:fs/promises";
import { availableParallelism, tmpdir } from "node:os";
import { join } from "node:path";
import { validateArchiveListing } from "./ffmpeg-provider";
import { readSystemResources } from "./system-resources";
import { WhisperModelId } from "../shared/types";

/**
 * whisper.cpp publishes its Windows binaries on build tags (bNNNN), not on the vX.Y.Z tags.
 * Pinned by SHA-256 like the FFmpeg download, so a changed upstream asset is rejected.
 */
export interface WhisperBuild {
  tag: string;
  url: string;
  sha256: string;
  bytes: number;
  /** Folder under the whisper root. */
  folder: string;
}

export const WHISPER_BUILD: WhisperBuild = {
  tag: "b5907",
  url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-x64.zip",
  sha256: "ecca07b277d943e9b9f4712856a144b857271a6b333104e511e1988e80db582b",
  bytes: 9_168_428,
  folder: "bin"
};

/**
 * NVIDIA build (CUDA 12.4 runtime bundled, so no CUDA toolkit is needed; driver 550+).
 * Same models, same text, ~13x faster on an RTX 4060 with large-v3-turbo. ~1.3 GB unpacked.
 */
export const WHISPER_CUDA_BUILD: WhisperBuild = {
  tag: "b5907",
  url: "https://github.com/ggml-org/whisper.cpp/releases/download/b5907/whisper-bin-win-cuda-12.4.0-x64.zip",
  sha256: "34f872ce724ca1ff0a4afca481853e5ee74250f8cb22153e499f953562846039",
  bytes: 735_571_214,
  folder: "bin-cuda"
};

export interface WhisperModelInfo {
  id: WhisperModelId;
  label: string;
  file: string;
  url: string;
  sha256: string;
  bytes: number;
}

const MODEL_BASE_URL = "https://huggingface.co/ggerganov/whisper.cpp/resolve/main";

export const WHISPER_MODELS: Record<WhisperModelId, WhisperModelInfo> = {
  base: {
    id: "base",
    label: "Snel",
    file: "ggml-base.bin",
    url: `${MODEL_BASE_URL}/ggml-base.bin`,
    sha256: "60ed5bc3dd14eea856493d334349b405782ddcaf0028d4b5df4088345fba2efe",
    bytes: 147_951_465
  },
  small: {
    id: "small",
    label: "Normaal",
    file: "ggml-small.bin",
    url: `${MODEL_BASE_URL}/ggml-small.bin`,
    sha256: "1be3a9b2063867b937e64e2ec7483364a79917e157fa98c5d94b5c1fffea987b",
    bytes: 487_601_967
  },
  "large-v3-turbo": {
    id: "large-v3-turbo",
    label: "Nauwkeurig",
    file: "ggml-large-v3-turbo-q5_0.bin",
    url: `${MODEL_BASE_URL}/ggml-large-v3-turbo-q5_0.bin`,
    sha256: "394221709cd5ad1f40c46e6031ca61bce88931e6e088c188294c6d5a55ffa7e2",
    bytes: 574_041_195
  },
  "large-v3": {
    id: "large-v3",
    label: "Zeer nauwkeurig",
    file: "ggml-large-v3-q5_0.bin",
    url: `${MODEL_BASE_URL}/ggml-large-v3-q5_0.bin`,
    sha256: "d75795ecff3f83b5faa89d1900604ad8c780abd5739fae406de19f23ecd98ad1",
    bytes: 1_081_140_203
  }
};

/**
 * Silero voice-activity model. whisper.cpp skips silence with it, which is where Whisper
 * invents text and falls into repetition loops (pauses between slides in a lecture).
 */
export const WHISPER_VAD_MODEL = {
  file: "ggml-silero-v6.2.0.bin",
  url: "https://huggingface.co/ggml-org/whisper-vad/resolve/main/ggml-silero-v6.2.0.bin",
  sha256: "2aa269b785eeb53a82983a20501ddf7c1d9c48e33ab63a41391ac6c9f7fb6987",
  bytes: 885_098
} as const;

export function isWhisperModelId(value: unknown): value is WhisperModelId {
  return typeof value === "string" && Object.prototype.hasOwnProperty.call(WHISPER_MODELS, value);
}

export interface WhisperStatus {
  state: "checking" | "available" | "missing" | "error";
  /** whisper-cli.exe (CPU build) is present and starts. */
  binary: boolean;
  location: string | null;
  /** NVIDIA build is present and starts. */
  cuda: boolean;
  cudaLocation: string | null;
  /** Name of the detected NVIDIA GPU, or null when there is none. */
  nvidiaGpu: string | null;
  /** Which models are fully downloaded. */
  models: Record<WhisperModelId, boolean>;
  /** Silence-detection model present (optional; transcription works without it). */
  vad: boolean;
  message: string;
}

export interface WhisperRuntime {
  /** Preferred executable: the NVIDIA build when it is usable, otherwise the CPU build. */
  cliPath: string;
  accelerator: "cuda" | "cpu";
  /** CPU build to retry with when the NVIDIA build fails (driver issue, out of VRAM). */
  fallbackCliPath: string | null;
  modelPath: string;
  modelLabel: string;
  /** Silero VAD model, or null when it could not be downloaded. */
  vadModelPath: string | null;
  threads: number;
}

function log(message: string): void {
  console.log(`[Whisper] ${new Date().toISOString()} ${message}`);
}

function noModels(): Record<WhisperModelId, boolean> {
  return { base: false, small: false, "large-v3-turbo": false, "large-v3": false };
}

/** Windows' own bsdtar reads .zip; Git's GNU tar earlier on PATH does not. */
function tarCommand(): string {
  if (process.platform !== "win32") return "tar";
  const systemTar = join(process.env.SystemRoot ?? "C:\\Windows", "System32", "tar.exe");
  return existsSync(systemTar) ? systemTar : "tar";
}

export interface DownloadOptions {
  url: string;
  destination: string;
  sha256: string;
  expectedBytes: number;
  onBytes?: (received: number) => void;
  /** Abort when no data arrives for this long. A total timeout would kill slow but healthy downloads. */
  idleTimeoutMs?: number;
  fetchImpl?: typeof fetch;
}

/**
 * Streams a download to disk while hashing it; the destination only appears once the
 * size and SHA-256 match. Large models never sit in memory as one Buffer.
 */
export async function downloadVerified(options: DownloadOptions): Promise<void> {
  const fetchImpl = options.fetchImpl ?? fetch;
  const idleTimeoutMs = options.idleTimeoutMs ?? 60_000;
  const partial = `${options.destination}.partial`;
  const controller = new AbortController();
  let idleTimer: NodeJS.Timeout | null = null;
  const armIdle = (): void => {
    if (idleTimer) clearTimeout(idleTimer);
    idleTimer = setTimeout(() => controller.abort(new Error("timeout")), idleTimeoutMs);
  };
  armIdle();
  rmSync(partial, { force: true });
  let output: WriteStream | null = null;
  const writeChunk = (stream: WriteStream, chunk: Buffer): Promise<void> => new Promise((resolve, reject) => {
    stream.write(chunk, (error) => (error ? reject(error) : resolve()));
  });
  try {
    let response: Response;
    try {
      response = await fetchImpl(options.url, { signal: controller.signal, redirect: "follow" });
    } catch (error) {
      throw new Error(`Download mislukt: ${controller.signal.aborted ? "geen verbinding (timeout)" : (error as Error).message}`);
    }
    if (!response.ok || !response.body) throw new Error(`Download mislukt (HTTP ${response.status}).`);
    // Open the file only once there is something to write, and wait for it: a stream that is still
    // opening when the download fails would recreate the .partial after cleanup.
    const stream = createWriteStream(partial);
    output = stream;
    stream.on("error", () => undefined); // errors reach us through write/end callbacks
    await once(stream, "open");
    const hash = createHash("sha256");
    let received = 0;
    try {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        armIdle();
        const buffer = Buffer.from(chunk);
        received += buffer.length;
        if (received > options.expectedBytes) throw new Error("Download is groter dan verwacht.");
        hash.update(buffer);
        await writeChunk(stream, buffer);
        options.onBytes?.(received);
      }
    } catch (error) {
      if (controller.signal.aborted) throw new Error("Download onderbroken: er kwam te lang geen data binnen.");
      throw error;
    }
    await new Promise<void>((resolve, reject) => stream.end((error?: Error | null) => (error ? reject(error) : resolve())));
    if (received !== options.expectedBytes) throw new Error(`Download onvolledig (${received} van ${options.expectedBytes} bytes).`);
    if (hash.digest("hex") !== options.sha256) throw new Error("Checksumcontrole van de download is mislukt.");
    rmSync(options.destination, { force: true });
    renameSync(partial, options.destination);
  } catch (error) {
    const stream = output;
    if (stream && !stream.closed) {
      await new Promise<void>((resolve) => {
        stream.once("close", () => resolve());
        stream.destroy();
      });
    }
    rmSync(partial, { force: true });
    throw error;
  } finally {
    if (idleTimer) clearTimeout(idleTimer);
  }
}

export class WhisperProvider {
  private status: WhisperStatus = {
    state: "checking", binary: false, location: null, cuda: false, cudaLocation: null, nvidiaGpu: null,
    models: noModels(), vad: false, message: "Spraakherkenning wordt gecontroleerd..."
  };
  private installing: Promise<WhisperStatus> | null = null;

  /**
   * @param rootDirectory Folder that holds bin/, bin-cuda/ and models/ (next to the app, like ffmpeg/).
   * @param detectNvidia Returns the NVIDIA GPU name, or null. Injected for tests.
   */
  constructor(
    private readonly rootDirectory: string,
    private readonly detectNvidia: () => Promise<string | null> = async () => (await readSystemResources()).nvidia?.name ?? null
  ) {}

  getStatus(): WhisperStatus { return this.status; }
  isInstalling(): boolean { return this.installing !== null; }

  private get modelDirectory(): string { return join(this.rootDirectory, "models"); }

  getModelPath(model: WhisperModelId): string {
    return join(this.modelDirectory, WHISPER_MODELS[model].file);
  }

  private get vadModelPath(): string { return join(this.modelDirectory, WHISPER_VAD_MODEL.file); }

  private hasVad(): boolean {
    return existsSync(this.vadModelPath) && statSync(this.vadModelPath).size === WHISPER_VAD_MODEL.bytes;
  }

  /**
   * Downloads the small VAD model when it is missing. Installs from 1.4.0 predate it, so this
   * also runs at startup and before a batch. Failure (offline) is not fatal.
   */
  async ensureVad(): Promise<boolean> {
    if (this.hasVad()) return true;
    try {
      mkdirSync(this.modelDirectory, { recursive: true });
      await downloadVerified({ url: WHISPER_VAD_MODEL.url, destination: this.vadModelPath, sha256: WHISPER_VAD_MODEL.sha256, expectedBytes: WHISPER_VAD_MODEL.bytes, idleTimeoutMs: 20_000 });
      this.status = { ...this.status, vad: true };
      return true;
    } catch (error) {
      log(`VAD model download failed: ${(error as Error).message}`);
      return false;
    }
  }

  /** Runtime for one transcription batch, or an error message explaining what is missing. */
  runtimeFor(model: WhisperModelId): WhisperRuntime | string {
    if (!this.status.binary || !this.status.location) return "Spraakherkenning is niet geïnstalleerd. Installeer ze via Instellingen.";
    if (!this.status.models[model]) {
      return `Het spraakmodel "${WHISPER_MODELS[model].label}" is nog niet gedownload. Installeer het via Instellingen.`;
    }
    const cpuPath = join(this.status.location, "whisper-cli.exe");
    const useCuda = Boolean(this.status.cuda && this.status.cudaLocation && this.status.nvidiaGpu);
    return {
      cliPath: useCuda ? join(this.status.cudaLocation!, "whisper-cli.exe") : cpuPath,
      accelerator: useCuda ? "cuda" : "cpu",
      fallbackCliPath: useCuda ? cpuPath : null,
      modelPath: this.getModelPath(model),
      modelLabel: WHISPER_MODELS[model].label,
      vadModelPath: this.hasVad() ? this.vadModelPath : null,
      // whisper.cpp stops scaling well past ~8 threads; leave one core for the UI.
      threads: Math.max(1, Math.min(8, availableParallelism() - 1))
    };
  }

  async detect(): Promise<WhisperStatus> {
    const models = noModels();
    for (const info of Object.values(WHISPER_MODELS)) {
      const path = this.getModelPath(info.id);
      // Hashing ~500 MB at every start is too slow; the hash was checked when it was downloaded.
      models[info.id] = existsSync(path) && statSync(path).size === info.bytes;
    }
    const [cpu, cuda, nvidiaGpu] = await Promise.all([
      this.checkBuild(WHISPER_BUILD),
      this.checkBuild(WHISPER_CUDA_BUILD),
      this.detectNvidia().catch(() => null)
    ]);
    const base = { models, nvidiaGpu, cuda: cuda.ok, cudaLocation: cuda.location, vad: this.hasVad() };
    if (!cpu.location) {
      this.status = { ...base, state: "missing", binary: false, location: null, message: "Spraakherkenning is niet geïnstalleerd." };
      return this.status;
    }
    if (!cpu.ok) {
      this.status = { ...base, state: "error", binary: false, location: cpu.location, message: "whisper-cli.exe kon niet worden gestart. Installeer de spraakherkenning opnieuw." };
      return this.status;
    }
    const anyModel = Object.values(models).some(Boolean);
    this.status = {
      ...base,
      state: anyModel ? "available" : "missing",
      binary: true,
      location: cpu.location,
      message: anyModel ? "Spraakherkenning is klaar." : "Er is nog geen spraakmodel gedownload."
    };
    return this.status;
  }

  private async checkBuild(build: WhisperBuild): Promise<{ ok: boolean; location: string | null }> {
    const location = await this.findCliDirectory(join(this.rootDirectory, build.folder)).catch(() => null);
    if (!location) return { ok: false, location: null };
    // --help also loads the DLLs next to the exe, so a broken or partial copy fails here.
    const check = await runQuiet(join(location, "whisper-cli.exe"), ["--help"], 20_000);
    if (!check.ok) log(`${build.folder}/whisper-cli --help failed: ${check.error}`);
    return { ok: check.ok, location };
  }

  /**
   * Downloads whatever is missing for `model`: the CPU program, the model and, with `cuda`,
   * the NVIDIA program. The CPU program is always kept as fallback. One install at a time.
   */
  install(model: WhisperModelId, onProgress: (percent: number) => void, options: { cuda?: boolean } = {}): Promise<WhisperStatus> {
    if (this.installing) return this.installing;
    this.installing = this.runInstall(model, onProgress, options.cuda === true).finally(() => { this.installing = null; });
    return this.installing;
  }

  private async runInstall(model: WhisperModelId, onProgress: (percent: number) => void, wantCuda: boolean): Promise<WhisperStatus> {
    await this.detect();
    const info = WHISPER_MODELS[model];
    const needBinary = !this.status.binary;
    const needModel = !this.status.models[model];
    const needCuda = wantCuda && !this.status.cuda;
    if (needCuda && !this.status.nvidiaGpu) throw new Error("Er is geen NVIDIA-videokaart gevonden.");
    const totalBytes = (needBinary ? WHISPER_BUILD.bytes : 0) + (needModel ? info.bytes : 0) + (needCuda ? WHISPER_CUDA_BUILD.bytes : 0);
    let doneBytes = 0;
    const report = (received: number): void => {
      if (totalBytes > 0) onProgress(Math.min(99, Math.round((doneBytes + received) / totalBytes * 100)));
    };
    onProgress(0);
    if (needBinary) {
      log(`Installing whisper.cpp ${WHISPER_BUILD.tag}`);
      await this.installBinary(WHISPER_BUILD, report);
      doneBytes += WHISPER_BUILD.bytes;
    }
    if (needModel) {
      log(`Downloading model ${info.file}`);
      mkdirSync(this.modelDirectory, { recursive: true });
      await downloadVerified({ url: info.url, destination: this.getModelPath(model), sha256: info.sha256, expectedBytes: info.bytes, onBytes: report });
      doneBytes += info.bytes;
    }
    await this.ensureVad();
    if (needCuda) {
      log(`Installing whisper.cpp CUDA ${WHISPER_CUDA_BUILD.tag}`);
      await this.installBinary(WHISPER_CUDA_BUILD, report);
    }
    const status = await this.detect();
    if (!status.binary || !status.models[model]) throw new Error(status.message);
    if (needCuda && !status.cuda) throw new Error("De NVIDIA-versie kon niet worden gestart. Werk de NVIDIA-driver bij; transcriberen blijft via de processor werken.");
    onProgress(100);
    return status;
  }

  private async installBinary(build: WhisperBuild, onBytes: (received: number) => void): Promise<void> {
    const temporary = join(tmpdir(), `video-compressor-whisper-${Date.now()}`);
    const archive = join(temporary, "whisper.zip");
    const target = join(this.rootDirectory, build.folder);
    const staging = `${target}.new`;
    mkdirSync(temporary, { recursive: true });
    try {
      await downloadVerified({ url: build.url, destination: archive, sha256: build.sha256, expectedBytes: build.bytes, onBytes });
      const tar = tarCommand();
      const listing = await runQuiet(tar, ["-tf", archive], 30_000);
      if (!listing.ok) throw new Error(`Archiefcontrole mislukt: ${listing.error ?? "onbekende fout"}`);
      validateArchiveListing(listing.stdout);
      rmSync(staging, { recursive: true, force: true });
      mkdirSync(staging, { recursive: true });
      // The CUDA archive unpacks to ~1.3 GB; give slow disks time.
      const extraction = await runQuiet(tar, ["-xf", archive, "-C", staging], 600_000);
      if (!extraction.ok) throw new Error(`Uitpakken mislukt: ${extraction.error ?? "onbekende fout"}`);
      await this.findCliDirectory(staging);
      // Swap only after a good extraction, so a failed update keeps the old working copy.
      rmSync(target, { recursive: true, force: true });
      renameSync(staging, target);
    } finally {
      rmSync(staging, { recursive: true, force: true });
      rmSync(temporary, { recursive: true, force: true });
    }
  }

  private async findCliDirectory(root: string, depth = 0): Promise<string> {
    if (existsSync(join(root, "whisper-cli.exe"))) return root;
    if (depth < 3) {
      for (const entry of await readdir(root, { withFileTypes: true })) {
        if (!entry.isDirectory()) continue;
        const found = await this.findCliDirectory(join(root, entry.name), depth + 1).catch(() => null);
        if (found) return found;
      }
    }
    throw new Error("Het whisper.cpp-archief bevat geen whisper-cli.exe.");
  }
}

function runQuiet(command: string, args: string[], timeoutMs: number): Promise<{ ok: boolean; stdout: string; error?: string }> {
  return new Promise((resolve) => {
    let stdout = "";
    let stderr = "";
    let settled = false;
    const finish = (result: { ok: boolean; stdout: string; error?: string }): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      resolve(result);
    };
    const child = spawn(command, args, { windowsHide: true, shell: false });
    const timer = setTimeout(() => {
      child.kill();
      finish({ ok: false, stdout, error: `Timeout na ${timeoutMs} ms` });
    }, timeoutMs);
    child.stdout.on("data", (chunk: Buffer) => { stdout += chunk.toString(); if (stdout.length > 256_000) stdout = stdout.slice(-256_000); });
    child.stderr.on("data", (chunk: Buffer) => { stderr = (stderr + chunk.toString()).slice(-4000); });
    child.once("error", (error) => finish({ ok: false, stdout, error: error.message }));
    child.once("close", (code) => finish({ ok: code === 0, stdout, error: code === 0 ? undefined : `Exitcode ${code}. ${stderr.slice(-500)}` }));
  });
}
