import { app, BrowserWindow, dialog, ipcMain, nativeTheme, shell } from "electron";
import { existsSync, statSync } from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { BatchManager } from "./core/batch-manager";
import { computeAdaptiveConcurrency, maxPixelsInBatch } from "./core/concurrency";
import { selectEncoder } from "./core/encoders";
import { probeFile } from "./core/probe";
import { readSystemResources } from "./core/system-resources";
import { cleanupStaleWorkDirs } from "./core/temp-cleanup";
import { BatchItem, BatchRuntimeInfo } from "./shared/types";
import { FfmpegProvider } from "./core/ffmpeg-provider";
import { AppUpdater } from "./core/updater";
import { isWhisperModelId, WhisperProvider, WhisperRuntime } from "./core/whisper-provider";
import { MAX_TERMS_LENGTH } from "./core/terms";
import { migrateFfmpegStorage, migrateFolder } from "./core/storage-migration";

type ThemeSource = "system" | "light" | "dark";

function windowBackground(): string {
  return nativeTheme.shouldUseDarkColors ? "#202020" : "#F3F3F3";
}

const APP_USER_MODEL_ID = "com.video-compressor.desktop";
const SHORTCUT_NAME = "Video Compressor.lnk";

if (process.platform === "win32") {
  app.setAppUserModelId(APP_USER_MODEL_ID);
  // Hybrid NVIDIA/AMD laptops can hang Chromium GPU init so the window never appears.
  app.disableHardwareAcceleration();
}

const gotSingleInstanceLock = app.requestSingleInstanceLock();
if (!gotSingleInstanceLock) {
  app.quit();
}

/** Installatiemap (naast de .exe) of de projectmap tijdens ontwikkeling. */
function appDirectory(): string {
  return app.isPackaged ? dirname(app.getPath("exe")) : process.cwd();
}

/**
 * Stille NSIS-updates laten Startmenu-/bureaubladsnelkoppelingen soms weg.
 * Herstel ze bij elke start van de geïnstalleerde app.
 */
function ensureWindowsShortcuts(): void {
  if (process.platform !== "win32" || !app.isPackaged) return;
  const exePath = app.getPath("exe");
  const options = {
    target: exePath,
    cwd: dirname(exePath),
    description: "Video Compressor",
    icon: exePath,
    iconIndex: 0,
    appUserModelId: APP_USER_MODEL_ID
  };
  const shortcuts = [
    join(app.getPath("appData"), "Microsoft", "Windows", "Start Menu", "Programs", SHORTCUT_NAME),
    join(app.getPath("desktop"), SHORTCUT_NAME)
  ];
  for (const shortcutPath of shortcuts) {
    try {
      if (existsSync(shortcutPath)) {
        shell.writeShortcutLink(shortcutPath, "update", options);
      } else {
        shell.writeShortcutLink(shortcutPath, "create", options);
      }
    } catch (error) {
      console.warn(`[Shortcuts] Kon snelkoppeling niet schrijven: ${shortcutPath}`, error);
    }
  }
}

/**
 * Downloads (FFmpeg, speech recognition) live in userData, not next to the .exe: an NSIS update
 * replaces the whole install folder, which deleted them on every update up to 1.4.2.
 * userData survives updates and is removed by a real uninstall (installer.nsh).
 */
function ffmpegRoot(): string {
  return migrateFfmpegStorage(appDirectory(), app.getPath("userData"));
}

function whisperDirectory(): string {
  return migrateFolder(join(appDirectory(), "whisper"), join(app.getPath("userData"), "whisper"));
}

let activeBatch: BatchManager | null = null;
let mainWindow: BrowserWindow | null = null;
/** Per-item progress of the running batch, for the Windows taskbar. */
const batchProgress = new Map<string, number>();
let quitConfirmed = false;

const VIDEO_EXTENSIONS = ["ts", "m2ts", "mts", "mp4", "m4v", "mov", "mkv", "avi", "webm", "wmv", "flv", "mpg", "mpeg", "3gp", "vob"];

function requirePath(value: unknown, name: string): string {
  if (typeof value !== "string" || !value.trim() || value.includes("\0") || !isAbsolute(value)) throw new Error(`${name} moet een absoluut bestandspad zijn.`);
  return value;
}

function validateBatchItem(item: BatchItem): void {
  if (!item || typeof item !== "object" || typeof item.id !== "string") throw new Error("Ongeldig batchitem.");
  requirePath(item.inputPath, "Invoerpad");
  if (!item.id || !Number.isFinite(item.metadata.duration) || item.metadata.duration <= 0) throw new Error("Ongeldige batchmetadata.");
  if (!["compress", "convert", "transcribe"].includes(item.settings.mode)) throw new Error("Ongeldige verwerkingsmodus.");
  if (item.settings.mode === "transcribe") {
    if (!isWhisperModelId(item.settings.whisperModel ?? "small")) throw new Error("Ongeldig spraakmodel.");
    if (!["auto", "nl", "en", "fr", "de", "es"].includes(item.settings.transcriptLanguage ?? "auto")) throw new Error("Ongeldige taal.");
    const terms = item.settings.transcriptTerms;
    if (terms !== undefined && (typeof terms !== "string" || terms.length > MAX_TERMS_LENGTH)) throw new Error("De lijst met vaktermen is te lang.");
    const termList = item.settings.transcriptTermList;
    if (termList !== undefined && (typeof termList !== "string" || termList.length > 40)) throw new Error("Ongeldige naam van de vaktermenlijst.");
    const subtitles = item.settings.transcriptSubtitles;
    if (subtitles !== undefined && typeof subtitles !== "boolean") throw new Error("Ongeldige ondertitelkeuze.");
  }
  if (item.settings.mode === "compress" && (!Number.isFinite(item.settings.targetMb) || item.settings.targetMb <= 0)) throw new Error("Doelgrootte moet groter zijn dan 0 MB.");
  if (!["h264", "h265"].includes(item.settings.videoCodec)) throw new Error("Ongeldige compressie-instellingen.");
  if (!["ultrafast", "veryfast", "faster", "fast", "medium", "slow"].includes(item.settings.preset)) throw new Error("Ongeldige compressie-instellingen.");
  const preference = item.settings.encoderPreference ?? "auto";
  if (!["auto", "cpu", "nvidia", "intel", "amd"].includes(preference)) throw new Error("Ongeldige encoderkeuze.");
}

function showMainWindow(window: BrowserWindow): void {
  if (window.isDestroyed()) return;
  if (!window.isVisible()) window.show();
  if (window.isMinimized()) window.restore();
  window.focus();
}

function createWindow(): BrowserWindow {
  const window = new BrowserWindow({
    width: 1280, height: 900, minWidth: 1100, minHeight: 700,
    backgroundColor: windowBackground(),
    show: false,
    webPreferences: {
      preload: join(__dirname, "preload.js"),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false
    }
  });
  // ready-to-show can hang on some GPU/driver setups; always force-show as fallback.
  let shown = false;
  const reveal = (): void => {
    if (shown || window.isDestroyed()) return;
    shown = true;
    showMainWindow(window);
  };
  window.once("ready-to-show", reveal);
  window.webContents.once("did-finish-load", reveal);
  setTimeout(reveal, 1500);
  window.webContents.on("did-fail-load", (_event, errorCode, errorDescription, validatedURL) => {
    console.error(`[Renderer] Failed to load (${errorCode}): ${errorDescription} - ${validatedURL}`);
    reveal();
  });
  window.webContents.on("console-message", (_event, level, message, line, sourceId) => {
    console.log(`[Renderer] level=${level} ${sourceId}:${line} ${message}`);
  });
  window.loadFile(join(__dirname, "renderer", "index.html"));
  return window;
}

if (gotSingleInstanceLock) {
app.whenReady().then(() => {
  // Show the window first; shortcuts/cleanup must not delay first paint.
  const window = createWindow();
  mainWindow = window;
  window.on("closed", () => {
    if (mainWindow === window) mainWindow = null;
  });
  window.on("focus", () => window.flashFrame(false));
  // Closing mid-batch would silently throw away running encodes: ask first.
  window.on("close", (event) => {
    if (!activeBatch || quitConfirmed) return;
    const choice = dialog.showMessageBoxSync(window, {
      type: "warning",
      title: "Video Compressor",
      message: "Er worden nog video's verwerkt",
      detail: "Als je nu afsluit, worden de lopende bestanden gestopt. Bestanden die al klaar zijn, blijven bewaard.",
      buttons: ["Doorgaan met verwerken", "Stoppen en afsluiten"],
      defaultId: 0,
      cancelId: 0,
      noLink: true
    });
    if (choice === 0) {
      event.preventDefault();
      return;
    }
    quitConfirmed = true;
    activeBatch?.cancelAll();
  });
  setImmediate(() => {
    ensureWindowsShortcuts();
    const staleWork = cleanupStaleWorkDirs();
    if (staleWork.removed.length || staleWork.failed.length) {
      console.log(`[TempCleanup] scanned=${staleWork.scanned} removed=${staleWork.removed.length} failed=${staleWork.failed.length}`);
    }
  });
  const provider = new FfmpegProvider(join(process.resourcesPath, "ffmpeg"), ffmpegRoot());
  const updater = new AppUpdater();
  const whisperProvider = new WhisperProvider(whisperDirectory());
  const sendWhisperStatus = () => {
    if (!window.isDestroyed()) window.webContents.send("whisper-status", whisperProvider.getStatus());
  };
  let binaryStatus = provider.getStatus();
  const sendBinaryStatus = () => {
    binaryStatus = provider.getStatus();
    window.webContents.send("binaries", binaryStatus);
    // "checking" is not an error: only report a real failure to find FFmpeg.
    if (!binaryStatus.available && binaryStatus.state !== "checking") window.webContents.send("binary-error", binaryStatus.message);
  };
  let lastUpdateState = updater.getState();
  const refreshTaskbar = () => {
    if (window.isDestroyed()) return;
    if (activeBatch && batchProgress.size) {
      const total = [...batchProgress.values()].reduce((sum, value) => sum + value, 0);
      window.setProgressBar(Math.max(0.01, total / (batchProgress.size * 100)));
    } else if (lastUpdateState.status === "downloading") {
      window.setProgressBar(Math.max(0.01, lastUpdateState.percent / 100));
    } else {
      window.setProgressBar(-1);
    }
  };
  const sendUpdateState = () => {
    lastUpdateState = updater.getState();
    refreshTaskbar();
    if (!window.isDestroyed()) window.webContents.send("update-status", lastUpdateState);
  };
  updater.setBusyCheck(() => activeBatch !== null);
  updater.onChange(() => sendUpdateState());
  updater.start(window);
  window.webContents.on("did-finish-load", () => {
    sendBinaryStatus();
    sendUpdateState();
    sendWhisperStatus();
  });
  ipcMain.handle("app-info", () => ({
    name: app.getName(),
    version: app.getVersion(),
    packaged: app.isPackaged,
    userData: app.getPath("userData"),
    appDirectory: appDirectory(),
    electron: process.versions.electron
  }));
  ipcMain.handle("get-theme-source", () => nativeTheme.themeSource as ThemeSource);
  ipcMain.handle("set-theme-source", (_event, source: ThemeSource) => {
    if (source !== "system" && source !== "light" && source !== "dark") throw new Error("Ongeldige thema-instelling.");
    nativeTheme.themeSource = source;
    for (const browserWindow of BrowserWindow.getAllWindows()) {
      browserWindow.setBackgroundColor(windowBackground());
    }
    return nativeTheme.themeSource as ThemeSource;
  });
  nativeTheme.on("updated", () => {
    for (const browserWindow of BrowserWindow.getAllWindows()) {
      browserWindow.setBackgroundColor(windowBackground());
    }
  });
  ipcMain.handle("update-status", () => updater.getState());
  ipcMain.handle("update-check", () => updater.check());
  ipcMain.handle("update-download", () => updater.download());
  ipcMain.handle("update-install", () => updater.install());
  ipcMain.handle("ffmpeg-status", () => provider.getStatus());
  ipcMain.handle("recheck-ffmpeg", async () => {
    binaryStatus = await provider.detect();
    sendBinaryStatus();
    return binaryStatus;
  });
  ipcMain.handle("select-ffmpeg", async () => {
    const result = await dialog.showOpenDialog(window, { properties: ["openFile"], filters: [{ name: "FFmpeg executable", extensions: ["exe"] }] });
    if (result.canceled || !result.filePaths[0]) return provider.getStatus();
    binaryStatus = await provider.select(dirname(result.filePaths[0]));
    sendBinaryStatus();
    return binaryStatus;
  });
  ipcMain.handle("install-ffmpeg", async (event) => {
    binaryStatus = await provider.install((percent) => event.sender.send("ffmpeg-install-progress", percent));
    sendBinaryStatus();
    return binaryStatus;
  });
  ipcMain.handle("whisper-status", () => whisperProvider.getStatus());
  ipcMain.handle("install-whisper", async (event, model: unknown, cuda: unknown) => {
    if (!isWhisperModelId(model)) throw new Error("Ongeldig spraakmodel.");
    if (activeBatch) throw new Error("Wacht tot de verwerking klaar is voordat je de spraakherkenning installeert.");
    try {
      return await whisperProvider.install(model, (percent) => {
        if (!event.sender.isDestroyed()) event.sender.send("whisper-install-progress", percent);
      }, { cuda: cuda === true });
    } finally {
      sendWhisperStatus();
    }
  });
  ipcMain.handle("select-files", async () => (await dialog.showOpenDialog(window, { properties: ["openFile", "multiSelections"], filters: [{ name: "Video", extensions: VIDEO_EXTENSIONS }, { name: "Alle bestanden", extensions: ["*"] }] })).filePaths);
  ipcMain.handle("probe", async (_event, filePath: string) => {
    const safePath = requirePath(filePath, "Invoerbestand");
    if (!binaryStatus.available) {
      const size = statSync(safePath).size;
      return { size, duration: 0, width: 0, height: 0, frameRate: 0, videoCodec: "onbekend", audioCodec: null, audioChannels: null, audioSampleRate: null };
    }
    return probeFile(provider.getFfprobePath(), safePath);
  });
  ipcMain.handle("start-batch", async (event, items: BatchItem[], concurrency: number) => {
    if (activeBatch) throw new Error("Er draait al een batch.");
    if (!Array.isArray(items) || items.length === 0) throw new Error("De batch bevat geen bestanden.");
    if (!Number.isInteger(concurrency) || concurrency < 0 || concurrency > 8) throw new Error("Paralleliteit moet tussen 0 (auto) en 8 liggen.");
    if (!provider.getStatus().available) {
      binaryStatus = await provider.detect();
      sendBinaryStatus();
    }
    if (!provider.getStatus().available) throw new Error("FFmpeg/FFprobe zijn niet beschikbaar. Configureer eerst FFmpeg in Instellingen.");
    const ffmpegStatus = provider.getStatus();
    const preparedItems = await Promise.all(items.map(async (item) => {
      try {
        if (!item?.id) throw new Error("Ongeldig batchitem.");
        requirePath(item.inputPath, "Invoerpad");
        const metadata = await probeFile(provider.getFfprobePath(), item.inputPath);
        const prepared: BatchItem = { ...item, metadata, status: "queued", error: undefined };
        validateBatchItem(prepared);
        if (prepared.settings.videoCodec === "h265" && !ffmpegStatus.codecs.h265) {
          throw new Error("H.265 (libx265) is niet beschikbaar in de huidige FFmpeg-installatie. Kies H.264.");
        }
        return prepared;
      } catch (error) {
        const message = error instanceof Error ? error.message : "Bestand kon niet worden voorbereid.";
        return {
          ...item,
          status: "failed" as const,
          error: message,
          progress: { status: "error" as const, percent: 0, speed: "", etaSeconds: null, bitrate: "", message }
        };
      }
    }));
    // The renderer sends one mode per batch; a transcription batch needs the program and the chosen model.
    let whisper: WhisperRuntime | undefined;
    const transcribing = preparedItems.some((item) => item.status === "queued" && item.settings.mode === "transcribe");
    if (transcribing) {
      if (whisperProvider.isInstalling()) throw new Error("De spraakherkenning wordt nog geïnstalleerd. Wacht tot dat klaar is.");
      await whisperProvider.detect();
      // Installs from 1.4.0 lack the silence-detection model; fetch it (about 1 MB) before starting.
      if (whisperProvider.getStatus().binary) await whisperProvider.ensureVad();
      sendWhisperStatus();
      const model = preparedItems.find((item) => item.settings.mode === "transcribe")?.settings.whisperModel ?? "small";
      const runtime = whisperProvider.runtimeFor(model);
      if (typeof runtime === "string") throw new Error(runtime);
      whisper = runtime;
    }
    const queuedItems = preparedItems.filter((item) => item.status === "queued");
    const sample = queuedItems[0];
    const preference = sample?.settings.encoderPreference ?? "auto";
    const codec = sample?.settings.videoCodec ?? "h264";
    const selected = selectEncoder(preference, codec, ffmpegStatus.hardware);
    const resources = await readSystemResources();
    const concurrencyMode = concurrency === 0 ? "auto" as const : "manual" as const;
    // Whisper already uses every core for one file; running two at once only makes both slower.
    const effectiveConcurrency = transcribing ? 1 : concurrency === 0
      ? computeAdaptiveConcurrency({
          family: selected.family,
          maxPixels: maxPixelsInBatch(queuedItems),
          resources,
          maxConcurrency: 8
        })
      : concurrency;
    const runtime: BatchRuntimeInfo = {
      concurrency: effectiveConcurrency,
      concurrencyMode: transcribing ? "manual" : concurrencyMode,
      encoderFamily: whisper ? (whisper.accelerator === "cuda" ? "nvidia" : "cpu") : selected.family,
      encoderLabel: whisper ? `Whisper (${whisper.modelLabel}${whisper.accelerator === "cuda" ? " · NVIDIA" : ""})` : selected.label
    };
    activeBatch = new BatchManager(provider.getFfmpegPath(), effectiveConcurrency, {
      hardware: ffmpegStatus.hardware,
      runtime,
      whisper
    });
    batchProgress.clear();
    for (const item of preparedItems) batchProgress.set(item.id, item.status === "queued" ? 0 : 100);
    updater.refresh();
    refreshTaskbar();
    try {
      await activeBatch.start(preparedItems, (update) => {
        const { item } = update;
        batchProgress.set(item.id, item.status === "running"
          ? Math.max(0, Math.min(100, item.progress.percent))
          : item.status === "queued" ? 0 : 100);
        refreshTaskbar();
        if (!event.sender.isDestroyed()) event.sender.send("batch-update", update);
      });
    } finally {
      activeBatch = null;
      batchProgress.clear();
      refreshTaskbar();
      updater.refresh();
      if (!window.isDestroyed() && !window.isFocused()) window.flashFrame(true);
    }
  });
  ipcMain.on("cancel-batch", () => activeBatch?.cancelAll());
  ipcMain.on("cancel-item", (_event, id: string) => activeBatch?.cancelItem(id));
  ipcMain.handle("open-file", (_event, filePath: string) => shell.openPath(requirePath(filePath, "Bestand")));
  ipcMain.handle("show-in-folder", (_event, filePath: string) => shell.showItemInFolder(requirePath(filePath, "Pad")));
  ipcMain.handle("save-copy", async (event, filePath: string) => {
    requirePath(filePath, "Bestand");
    const isText = filePath.toLowerCase().endsWith(".txt");
    const filters = isText ? [{ name: "Tekstbestand", extensions: ["txt"] }] : [{ name: "MP4 video", extensions: ["mp4"] }];
    const result = await dialog.showSaveDialog(BrowserWindow.fromWebContents(event.sender)!, { defaultPath: filePath, filters });
    if (!result.canceled && result.filePath) {
      const { copyFile } = await import("node:fs/promises");
      await copyFile(filePath, result.filePath);
      return result.filePath;
    }
    return null;
  });
  void whisperProvider.detect().then(async (status) => {
    sendWhisperStatus();
    if (status.binary && !status.vad) {
      await whisperProvider.ensureVad();
      sendWhisperStatus();
    }
  }).catch((error: Error) => {
    console.warn(`[Whisper] Detectie mislukt: ${error.message}`);
  });
  void provider.detect().then((status) => {
    binaryStatus = status;
    sendBinaryStatus();
  }).catch((error: Error) => {
    binaryStatus = { ...provider.getStatus(), state: "error", message: `FFmpeg-controle mislukt: ${error.message}` };
    window.webContents.send("binaries", binaryStatus);
    window.webContents.send("binary-error", binaryStatus.message);
  });
});
} // gotSingleInstanceLock

app.on("second-instance", () => {
  if (mainWindow && !mainWindow.isDestroyed()) showMainWindow(mainWindow);
});

// Never leave FFmpeg running in the background after the app quits.
app.on("before-quit", () => activeBatch?.cancelAll());

app.on("window-all-closed", () => { if (process.platform !== "darwin") app.quit(); });
