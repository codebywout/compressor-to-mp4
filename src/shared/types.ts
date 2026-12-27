export type EncoderPreference = "auto" | "cpu" | "nvidia" | "intel" | "amd";
export type SpeedPreset = "ultrafast" | "veryfast" | "faster" | "fast" | "medium" | "slow";
export type ProcessingMode = "compress" | "convert" | "transcribe";
export type WhisperModelId = "base" | "small" | "large-v3-turbo" | "large-v3";
/** Whisper language code, or "auto" to let the model detect it. */
export type TranscriptLanguage = "auto" | "nl" | "en" | "fr" | "de" | "es";

export interface VideoMetadata {
  size: number;
  duration: number;
  width: number;
  height: number;
  frameRate: number;
  videoCodec: string;
  audioCodec: string | null;
  audioChannels: number | null;
  audioSampleRate: number | null;
}

export interface CompressionSettings {
  mode: ProcessingMode;
  targetMb: number;
  videoCodec: "h264" | "h265";
  audioBitrateKbps: number;
  resolution: "original" | "1080p" | "720p" | "480p";
  frameRate: "original" | number;
  preset: SpeedPreset;
  keepAudio: boolean;
  /** Hardware preference; defaults to auto when omitted (older clients). */
  encoderPreference?: EncoderPreference;
  /** Transcribe mode only; defaults to auto-detect. */
  transcriptLanguage?: TranscriptLanguage;
  /** Transcribe mode only; defaults to "small". */
  whisperModel?: WhisperModelId;
  /** Transcribe mode only: jargon to correct mis-heard words to, comma separated. */
  transcriptTerms?: string;
  /** Name of the course list the terms came from, shown in the info panel. */
  transcriptTermList?: string;
  /** Also write .srt subtitles next to the text (default on). */
  transcriptSubtitles?: boolean;
}

export interface CompressionProgress {
  status: "analyzing" | "encoding" | "completed" | "cancelled" | "error";
  percent: number;
  speed: string;
  etaSeconds: number | null;
  bitrate: string;
  message?: string;
  /** Encoder that is actively encoding (after resolution / fallback). */
  encoderLabel?: string;
}

export interface EncodingPerformance {
  encoderId: string;
  encoderLabel: string;
  preset: string;
  preference: EncoderPreference;
  fellBackToCpu: boolean;
  attempts: number;
  encodingMs: number;
  moveMs: number;
  totalMs: number;
  averageFps: number | null;
}

export interface CompressionResult {
  inputPath: string;
  outputPath: string;
  originalBytes: number;
  outputBytes: number;
  duration: number;
  videoBitrateKbps: number;
  settings: CompressionSettings;
  metadata: VideoMetadata;
  performance?: EncodingPerformance;
  /** Transcribe mode: words in the written .txt. */
  wordCount?: number;
  /** Transcribe mode: language used or detected by Whisper (e.g. "nl"). */
  detectedLanguage?: string;
  /** Transcribe mode: words corrected to one of the user's terms. */
  termCorrections?: number;
  /** Subtitles written next to the transcript. */
  subtitlePath?: string;
}

export type BatchItemStatus = "queued" | "running" | "completed" | "failed" | "cancelled";

export interface BatchItem {
  id: string;
  inputPath: string;
  metadata: VideoMetadata;
  settings: CompressionSettings;
  targetOverridden?: boolean;
  status: BatchItemStatus;
  progress: CompressionProgress;
  result?: CompressionResult;
  error?: string;
}

export interface BatchRuntimeInfo {
  concurrency: number;
  concurrencyMode: "auto" | "manual";
  encoderFamily: "cpu" | "nvidia" | "intel" | "amd";
  encoderLabel: string;
}

export interface BatchSummary {
  queued: number;
  running: number;
  completed: number;
  failed: number;
  cancelled: number;
  runtime?: BatchRuntimeInfo;
}

export interface BatchUpdate {
  item: BatchItem;
  summary: BatchSummary;
}
