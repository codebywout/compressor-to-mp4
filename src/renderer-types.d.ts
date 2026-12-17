import type { BatchItem, BatchUpdate, VideoMetadata, WhisperModelId } from "./shared/types";
import type { FfmpegStatus } from "./core/ffmpeg-provider";
import type { UpdateState } from "./core/updater";
import type { WhisperStatus } from "./core/whisper-provider";

export {};

declare global {
  interface Window {
    videoCompressor: {
      getAppInfo(): Promise<{ name: string; version: string; packaged: boolean; userData: string; appDirectory: string; electron: string }>;
      getPathForFile(file: File): string;
      setThemeSource(source: "system" | "light" | "dark"): Promise<"system" | "light" | "dark">;
      getThemeSource(): Promise<"system" | "light" | "dark">;
      getUpdateStatus(): Promise<UpdateState>;
      checkForUpdates(): Promise<UpdateState>;
      downloadUpdate(): Promise<UpdateState>;
      installUpdate(): Promise<boolean>;
      selectFiles(): Promise<string[]>;
      probe(path: string): Promise<VideoMetadata>;
      ffmpegStatus(): Promise<FfmpegStatus>;
      recheckFfmpeg(): Promise<FfmpegStatus>;
      selectFfmpeg(): Promise<FfmpegStatus>;
      installFfmpeg(): Promise<FfmpegStatus>;
      whisperStatus(): Promise<WhisperStatus>;
      installWhisper(model: WhisperModelId, cuda: boolean): Promise<WhisperStatus>;
      onWhisperStatus(callback: (status: WhisperStatus) => void): void;
      onWhisperInstallProgress(callback: (percent: number) => void): void;
      startBatch(items: BatchItem[], concurrency: number): Promise<void>;
      cancelBatch(): void;
      cancelItem(id: string): void;
      openFile(path: string): Promise<string>;
      showInFolder(path: string): Promise<void>;
      saveCopy(path: string): Promise<string | null>;
      onBinaryStatus(callback: (status: FfmpegStatus) => void): void;
      onFfmpegInstallProgress(callback: (percent: number) => void): void;
      onBatchUpdate(callback: (update: BatchUpdate) => void): void;
      onBinaryError(callback: (message: string) => void): void;
      onUpdateStatus(callback: (state: UpdateState) => void): void;
    };
  }
}
