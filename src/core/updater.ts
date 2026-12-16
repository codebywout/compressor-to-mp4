import { BrowserWindow, app } from "electron";
import { autoUpdater, type ProgressInfo } from "electron-updater";
import { releaseNotesToText } from "./release-notes";

export type UpdateStatus =
  | "disabled"
  | "idle"
  | "checking"
  | "available"
  | "not-available"
  | "downloading"
  | "downloaded"
  | "error";

export interface UpdateState {
  status: UpdateStatus;
  currentVersion: string;
  availableVersion: string | null;
  percent: number;
  bytesPerSecond: number;
  transferred: number;
  total: number;
  message: string;
  releaseNotes: string | null;
  /** True while a running batch blocks restarting to install. */
  installBlocked: boolean;
}

type UpdateListener = (state: UpdateState) => void;

function friendlyUpdateError(error: unknown): string {
  const message = error instanceof Error ? error.message : String(error ?? "");
  if (/Cannot find latest\.yml|latest\.yml.*404|HttpError:\s*404/i.test(message)) {
    return "De nieuwste versie staat nog niet volledig online. Probeer het later opnieuw.";
  }
  if (/ERR_INTERNET_DISCONNECTED|ENOTFOUND|EAI_AGAIN|ERR_NAME_NOT_RESOLVED|ERR_NETWORK_CHANGED/i.test(message)) {
    return "Geen internetverbinding. Probeer het opnieuw wanneer je online bent.";
  }
  if (/ETIMEDOUT|ECONNRESET|ESOCKETTIMEDOUT|ERR_CONNECTION|ERR_TIMED_OUT|socket hang up/i.test(message)) {
    return "De verbinding met GitHub viel weg. Probeer het opnieuw.";
  }
  if (/sha512 checksum mismatch|checksum/i.test(message)) {
    return "Het gedownloade bestand is beschadigd. Probeer de download opnieuw.";
  }
  if (/ENOSPC/i.test(message)) return "Niet genoeg schijfruimte voor de update.";
  if (!message) return "Er ging iets mis bij het zoeken naar updates.";
  const short = message.split("\n")[0]?.trim() || message;
  return short.length > 220 ? `${short.slice(0, 217)}…` : short;
}

export class AppUpdater {
  private state: UpdateState;
  private listener: UpdateListener | null = null;
  private started = false;
  private checkTimer: NodeJS.Timeout | null = null;
  private isBusy: () => boolean = () => false;

  constructor() {
    this.state = {
      status: app.isPackaged ? "idle" : "disabled",
      currentVersion: app.getVersion(),
      availableVersion: null,
      percent: 0,
      bytesPerSecond: 0,
      transferred: 0,
      total: 0,
      message: app.isPackaged ? "Nog niet gecontroleerd." : "Updates werken alleen in de geïnstalleerde app.",
      releaseNotes: null,
      installBlocked: false
    };

    autoUpdater.autoDownload = false;
    // A downloaded update is installed when the app is closed, even without "Restart now".
    autoUpdater.autoInstallOnAppQuit = true;
    autoUpdater.allowDowngrade = false;
    autoUpdater.allowPrerelease = false;

    autoUpdater.on("checking-for-update", () => {
      if (this.state.status === "downloading" || this.state.status === "downloaded") return;
      this.patch({ status: "checking", message: "Zoeken naar updates…", percent: 0 });
    });
    autoUpdater.on("update-available", (info) => {
      this.patch({
        status: "available",
        availableVersion: info.version,
        message: `Versie ${info.version} is beschikbaar.`,
        releaseNotes: releaseNotesToText(info.releaseNotes)
      });
    });
    autoUpdater.on("update-not-available", () => {
      this.patch({
        status: "not-available",
        availableVersion: null,
        message: `Je hebt de nieuwste versie (${app.getVersion()}).`,
        percent: 0,
        releaseNotes: null
      });
    });
    autoUpdater.on("download-progress", (progress: ProgressInfo) => {
      this.patch({
        status: "downloading",
        percent: Math.max(0, Math.min(100, progress.percent)),
        bytesPerSecond: progress.bytesPerSecond,
        transferred: progress.transferred,
        total: progress.total,
        message: this.state.availableVersion ? `Versie ${this.state.availableVersion} wordt gedownload…` : "Update wordt gedownload…"
      });
    });
    autoUpdater.on("update-downloaded", (info) => {
      this.patch({
        status: "downloaded",
        availableVersion: info.version,
        percent: 100,
        message: `Versie ${info.version} is klaar om te installeren.`,
        releaseNotes: releaseNotesToText(info.releaseNotes) ?? this.state.releaseNotes
      });
    });
    autoUpdater.on("error", (error) => {
      const wasDownloading = this.state.status === "downloading";
      this.patch({
        status: "error",
        message: wasDownloading ? `Download mislukt: ${friendlyUpdateError(error)}` : friendlyUpdateError(error),
        percent: 0
      });
    });
  }

  getState(): UpdateState {
    return { ...this.state, installBlocked: this.isBusy() };
  }

  onChange(listener: UpdateListener): void {
    this.listener = listener;
    listener(this.getState());
  }

  /** Tell the updater when work is running, so a restart never kills an encode. */
  setBusyCheck(isBusy: () => boolean): void {
    this.isBusy = isBusy;
  }

  /** Re-broadcast state (e.g. when a batch starts or ends and installBlocked changes). */
  refresh(): void {
    this.listener?.(this.getState());
  }

  start(window: BrowserWindow): void {
    if (this.started || !app.isPackaged) return;
    this.started = true;
    const schedule = () => {
      setTimeout(() => { void this.check().catch(() => undefined); }, 3_000);
      this.checkTimer = setInterval(() => {
        void this.check().catch(() => undefined);
      }, 6 * 60 * 60 * 1000);
    };
    if (window.webContents.isLoading()) {
      window.webContents.once("did-finish-load", schedule);
    } else {
      schedule();
    }
    window.on("closed", () => {
      if (this.checkTimer) clearInterval(this.checkTimer);
    });
  }

  async check(): Promise<UpdateState> {
    if (!app.isPackaged) return this.getState();
    if (this.state.status === "downloading" || this.state.status === "downloaded" || this.state.status === "checking") {
      return this.getState();
    }
    try {
      await autoUpdater.checkForUpdates();
    } catch (error) {
      this.patch({
        status: "error",
        message: friendlyUpdateError(error)
      });
    }
    return this.getState();
  }

  async download(): Promise<UpdateState> {
    if (!app.isPackaged) return this.getState();
    const retryAfterError = this.state.status === "error" && Boolean(this.state.availableVersion);
    if (this.state.status !== "available" && !retryAfterError) return this.getState();
    this.patch({
      status: "downloading",
      percent: 0,
      transferred: 0,
      total: 0,
      bytesPerSecond: 0,
      message: `Versie ${this.state.availableVersion} wordt gedownload…`
    });
    try {
      await autoUpdater.downloadUpdate();
    } catch (error) {
      this.patch({
        status: "error",
        message: `Download mislukt: ${friendlyUpdateError(error)}`
      });
    }
    return this.getState();
  }

  /** Returns false when the restart is refused (no update ready, or a batch is still running). */
  install(): boolean {
    if (!app.isPackaged || this.state.status !== "downloaded") return false;
    if (this.isBusy()) {
      this.refresh();
      return false;
    }
    setImmediate(() => autoUpdater.quitAndInstall(false, true));
    return true;
  }

  private patch(partial: Partial<UpdateState>): void {
    this.state = { ...this.state, ...partial, currentVersion: app.getVersion() };
    this.listener?.(this.getState());
  }
}
