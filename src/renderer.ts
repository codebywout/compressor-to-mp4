type BatchItem = import("./shared/types").BatchItem;
type CompressionResult = import("./shared/types").CompressionResult;
type CompressionSettings = import("./shared/types").CompressionSettings;
type FfmpegStatus = import("./core/ffmpeg-provider").FfmpegStatus;
type UpdateState = import("./core/updater").UpdateState;
type WhisperStatus = import("./core/whisper-provider").WhisperStatus;
type WhisperModelId = import("./shared/types").WhisperModelId;
type TranscriptLanguage = import("./shared/types").TranscriptLanguage;

type QueueFilter = "all" | "active" | "done" | "problem";
type ToastTone = "info" | "ok" | "error";
type PageId = "converter" | "history" | "settings" | "about";
type ThemePreference = "system" | "light" | "dark";

/** Same rules as src/core/app-storage.ts (tested there). */
interface TermList { name: string; terms: string; language?: TranscriptLanguage }
const MAX_TERM_LISTS = 30;
/** Same as MAX_TERMS_LENGTH in src/core/terms.ts. */
const MAX_TERMS_LENGTH = 5000;
const MAX_TERM_LIST_NAME = 40;
const MIGRATED_TERM_LIST = "Mijn vaktermen";

function sanitizeTermLists(value: unknown): TermList[] {
  if (!Array.isArray(value)) return [];
  const seen = new Set<string>();
  const lists: TermList[] = [];
  for (const entry of value as Array<Partial<TermList> | null>) {
    if (!entry || typeof entry.name !== "string" || typeof entry.terms !== "string") continue;
    const name = entry.name.replace(/\s+/g, " ").trim().slice(0, MAX_TERM_LIST_NAME);
    if (!name || seen.has(name.toLowerCase())) continue;
    seen.add(name.toLowerCase());
    const list: TermList = { name, terms: entry.terms.slice(0, MAX_TERMS_LENGTH) };
    if (entry.language === "auto" || (typeof entry.language === "string" && entry.language in LANGUAGE_LABEL)) list.language = entry.language;
    lists.push(list);
    if (lists.length >= MAX_TERM_LISTS) break;
  }
  return lists;
}

function readTermLists(value: { termLists?: unknown; activeTermList?: unknown; transcriptTerms?: unknown }): { lists: TermList[]; active: string } {
  let lists = sanitizeTermLists(value.termLists);
  if (value.termLists === undefined && typeof value.transcriptTerms === "string" && value.transcriptTerms.trim()) {
    lists = [{ name: MIGRATED_TERM_LIST, terms: value.transcriptTerms.slice(0, MAX_TERMS_LENGTH) }];
    return { lists, active: MIGRATED_TERM_LIST };
  }
  const active = typeof value.activeTermList === "string" && lists.some((list) => list.name === value.activeTermList) ? value.activeTermList : "";
  return { lists, active };
}

/** Term lists per course; "" = no list chosen. */
let termLists: TermList[] = [];
let activeTermList = "";
/** Language used without a course, and for courses that have none of their own yet. */
let generalLanguage: TranscriptLanguage = "auto";
const NEW_TERM_LIST = "__new__";

function activeTerms(): TermList | undefined {
  return termLists.find((list) => list.name === activeTermList);
}

function renderTermLists(): void {
  const select = $<HTMLSelectElement>("term-list");
  const option = (value: string, label: string): HTMLOptionElement => {
    const element = document.createElement("option");
    element.value = value;
    element.textContent = label;
    return element;
  };
  const sorted = [...termLists].sort((a, b) => a.name.localeCompare(b.name, "nl", { sensitivity: "base" }));
  select.replaceChildren(
    option("", "Geen"),
    ...sorted.map((list) => option(`list:${list.name}`, list.name)),
    option(NEW_TERM_LIST, "+ Nieuw vak…")
  );
  select.value = activeTermList ? `list:${activeTermList}` : "";
  const list = activeTerms();
  $("transcript-terms").classList.toggle("hidden", !list);
  $("term-list-delete").classList.toggle("hidden", !list);
  if (list) $<HTMLTextAreaElement>("transcript-terms").value = list.terms;
  $<HTMLSelectElement>("transcript-language").value = list?.language ?? generalLanguage;
  renderTermCount();
}

/** "42 termen", so a cut-off paste does not go unnoticed. Counted like parseTerms, roughly. */
function renderTermCount(): void {
  const list = activeTerms();
  const counter = $("term-count");
  counter.classList.toggle("hidden", !list || !$("term-list-new").classList.contains("hidden"));
  if (!list) return;
  const count = new Set(list.terms.split(/[,;\n\r]+/).map((term) => term.trim().toLowerCase()).filter((term) => term.length >= 3)).size;
  const full = list.terms.length >= MAX_TERMS_LENGTH;
  counter.textContent = full
    ? `${count} termen · de lijst is vol (${MAX_TERMS_LENGTH.toLocaleString("nl-BE")} tekens); wat erna kwam, is weggelaten`
    : `${count} ${count === 1 ? "term" : "termen"}`;
  counter.classList.toggle("warn", full);
}

function showNewTermList(show: boolean): void {
  $("term-list-new").classList.toggle("hidden", !show);
  $("term-list-row").classList.toggle("hidden", show);
  $("transcript-terms").classList.toggle("hidden", show || !activeTerms());
  renderTermCount();
  if (show) {
    const input = $<HTMLInputElement>("term-list-name");
    input.value = "";
    input.focus();
  }
}

function addTermList(): void {
  const input = $<HTMLInputElement>("term-list-name");
  const name = input.value.replace(/\s+/g, " ").trim().slice(0, MAX_TERM_LIST_NAME);
  if (!name) return input.focus();
  if (termLists.some((list) => list.name.toLowerCase() === name.toLowerCase())) {
    toast(`Er bestaat al een vak "${name}".`, "error");
    return input.focus();
  }
  if (termLists.length >= MAX_TERM_LISTS) {
    toast(`Je kunt maximaal ${MAX_TERM_LISTS} vakken bewaren. Verwijder eerst een vak.`, "error");
    return;
  }
  termLists.push({ name, terms: "", language: $<HTMLSelectElement>("transcript-language").value as TranscriptLanguage });
  activeTermList = name;
  showNewTermList(false);
  renderTermLists();
  $<HTMLTextAreaElement>("transcript-terms").focus();
  savePreferences();
}

function deleteTermList(): void {
  const list = activeTerms();
  if (!list) return;
  if (list.terms.trim() && !window.confirm(`Vak "${list.name}" met zijn vaktermen verwijderen?`)) return;
  termLists = termLists.filter((entry) => entry !== list);
  activeTermList = "";
  renderTermLists();
  savePreferences();
}

interface Preferences {
  mode?: CompressionSettings["mode"];
  transcriptLanguage?: TranscriptLanguage;
  whisperModel?: WhisperModelId;
  transcriptTerms?: string;
  transcriptSubtitles?: boolean;
  termLists?: TermList[];
  activeTermList?: string;
  targetMb?: number;
  concurrency?: number;
  audioBitrate?: string;
  videoCodec?: string;
  encoderPreference?: string;
  preset?: string;
  resolution?: string;
  frameRate?: string;
  keepAudio?: boolean;
  advanced?: boolean;
  theme?: ThemePreference;
}

interface HistoryEntry {
  id: string;
  inputPath: string;
  outputPath: string | null;
  finishedAt: string;
  originalBytes: number;
  outputBytes: number | null;
  status: "completed" | "failed" | "cancelled";
  error?: string;
  durationSeconds: number | null;
}

const STORAGE_KEY = "video-compressor.preferences.v1";
const HISTORY_KEY = "video-compressor.history.v1";
const STATUS_LABEL = { queued: "Wachtend", running: "Bezig", completed: "Voltooid", failed: "Fout", cancelled: "Geannuleerd" } as const;
const PAGE_COPY: Record<PageId, { title: string; subtitle: string }> = {
  converter: { title: "Converter", subtitle: "" },
  history: { title: "Geschiedenis", subtitle: "" },
  settings: { title: "Instellingen", subtitle: "" },
  about: { title: "Over", subtitle: "" }
};

const ENCODER_CHOICE_LABEL: Record<string, string> = {
  auto: "Automatisch",
  cpu: "Computer",
  nvidia: "NVIDIA",
  intel: "Intel",
  amd: "AMD"
};

const items = new Map<string, BatchItem>();
const dismissed = new Set<string>();
const historyEntries: HistoryEntry[] = [];
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;

let batchRunning = false;
let lastBatchRuntime: import("./shared/types").BatchRuntimeInfo | null = null;
let queueFilter: QueueFilter = "all";
let ffmpegReady = false;
let ffmpegState: FfmpegStatus["state"] = "checking";
let ffmpegStatusCache: FfmpegStatus | null = null;
let installing = false;
let reprobeRunning = false;
let summaryKey = "";
let selectedId: string | null = null;
let currentPage: PageId = "converter";
let appInfo: { name: string; version: string; packaged: boolean; userData: string; appDirectory: string; electron: string } | null = null;
let latestUpdate: UpdateState | null = null;
let lastUpdateCheck: Date | null = null;
let manualUpdateCheck = false;
let dismissedUpdateKey: string | null = null;
let addingFiles = false;
let whisperStatusCache: WhisperStatus | null = null;
let whisperInstalling = false;

/** Same numbers as WHISPER_MODELS in the main process; only used for UI copy. */
const WHISPER_MODEL_COPY: Record<WhisperModelId, { label: string; megabytes: number }> = {
  base: { label: "Snel", megabytes: 148 },
  small: { label: "Normaal", megabytes: 488 },
  "large-v3-turbo": { label: "Nauwkeurig", megabytes: 574 },
  "large-v3": { label: "Zeer nauwkeurig", megabytes: 1081 }
};
const WHISPER_PROGRAM_MEGABYTES = 9;
const WHISPER_CUDA_MEGABYTES = 735;
const LANGUAGE_LABEL: Record<string, string> = { nl: "Nederlands", en: "Engels", fr: "Frans", de: "Duits", es: "Spaans" };

function isTranscript(result: CompressionResult | null | undefined): boolean {
  return Boolean(result && (result.settings.mode === "transcribe" || result.outputPath.toLowerCase().endsWith(".txt")));
}

function selectedWhisperModel(): WhisperModelId {
  const value = $<HTMLSelectElement>("whisper-model").value;
  return value === "base" || value === "large-v3-turbo" || value === "large-v3" ? value : "small";
}

/** Null when transcription can start with the chosen model, otherwise what is missing. */
function whisperProblem(): string | null {
  const status = whisperStatusCache;
  if (!status || status.state === "checking") return "Spraakherkenning wordt gecontroleerd…";
  if (whisperInstalling) return "Spraakherkenning wordt geïnstalleerd…";
  if (!status.binary) return "Installeer eerst de spraakherkenning.";
  if (!status.models[selectedWhisperModel()]) return `Download eerst het model "${WHISPER_MODEL_COPY[selectedWhisperModel()].label}".`;
  return null;
}

function whisperDownloadMegabytes(model: WhisperModelId, withCuda = false): number {
  const status = whisperStatusCache;
  return (status?.binary ? 0 : WHISPER_PROGRAM_MEGABYTES)
    + (status?.models[model] ? 0 : WHISPER_MODEL_COPY[model].megabytes)
    + (withCuda && !status?.cuda ? WHISPER_CUDA_MEGABYTES : 0);
}

/** NVIDIA card present but the NVIDIA build is not installed yet. */
function cudaOffered(): boolean {
  return Boolean(whisperStatusCache?.nvidiaGpu && !whisperStatusCache.cuda);
}

function inlineWantsCuda(): boolean {
  return cudaOffered() && $<HTMLInputElement>("whisper-inline-cuda").checked;
}

function getApi(): Window["videoCompressor"] {
  if (!window.videoCompressor) throw new Error("De preload-API is niet geladen. Start de applicatie opnieuw.");
  return window.videoCompressor;
}

function fileName(path: string): string {
  return path.split(/[\\/]/).pop() ?? path;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes <= 0) return "—";
  if (bytes < 1_000_000) return `${(bytes / 1000).toFixed(1)} KB`;
  if (bytes < 1_000_000_000) return `${(bytes / 1_000_000).toFixed(1)} MB`;
  return `${(bytes / 1_000_000_000).toFixed(2)} GB`;
}

function formatDuration(seconds: number): string {
  if (!Number.isFinite(seconds) || seconds <= 0) return "—";
  const total = Math.floor(seconds);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainder = total % 60;
  if (hours > 0) return `${hours}:${String(minutes).padStart(2, "0")}:${String(remainder).padStart(2, "0")}`;
  return `${minutes}:${String(remainder).padStart(2, "0")}`;
}

function formatEta(seconds: number | null): string {
  if (seconds == null || !Number.isFinite(seconds)) return "";
  const total = Math.round(seconds);
  if (total < 5) return "bijna klaar";
  const minutes = Math.floor(total / 60);
  const remainder = total % 60;
  if (minutes >= 60) return `nog ${Math.floor(minutes / 60)} u ${minutes % 60} min`;
  if (minutes > 0) return `nog ${minutes} min ${remainder} s`;
  return `nog ${remainder} s`;
}

function toast(message: string, tone: ToastTone = "info"): void {
  const host = $("toasts");
  const element = document.createElement("div");
  element.className = `toast ${tone}`;
  element.setAttribute("role", "status");
  element.textContent = message;
  element.title = "Klik om te sluiten";
  element.onclick = () => element.remove();
  host.append(element);
  while (host.children.length > 4) host.firstElementChild?.remove();
  window.setTimeout(() => element.remove(), tone === "error" ? 9000 : 4600);
}

/** Windows notification, only when the user is looking elsewhere. */
function notify(title: string, body: string): void {
  if (document.hasFocus() || typeof Notification === "undefined") return;
  try {
    const notification = new Notification(title, { body, silent: false });
    notification.onclick = () => window.focus();
  } catch {
    // Notifications are optional.
  }
}

function currentMode(): CompressionSettings["mode"] {
  const checked = document.querySelector<HTMLInputElement>('input[name="processing-mode"]:checked');
  return checked?.value === "convert" || checked?.value === "transcribe" ? checked.value : "compress";
}

function readSettings(): CompressionSettings {
  const targetRaw = Number($<HTMLInputElement>("target-mb").value);
  const frame = $<HTMLSelectElement>("framerate").value;
  return {
    mode: currentMode(),
    targetMb: Number.isFinite(targetRaw) && targetRaw > 0 ? targetRaw : 50,
    videoCodec: $<HTMLSelectElement>("video-codec").value as CompressionSettings["videoCodec"],
    audioBitrateKbps: Number($<HTMLSelectElement>("audio-bitrate").value),
    resolution: $<HTMLSelectElement>("resolution").value as CompressionSettings["resolution"],
    frameRate: frame === "original" ? "original" : Number(frame),
    preset: $<HTMLSelectElement>("preset").value as CompressionSettings["preset"],
    keepAudio: $<HTMLInputElement>("keep-audio").checked,
    encoderPreference: $<HTMLSelectElement>("encoder-preference").value as CompressionSettings["encoderPreference"],
    transcriptLanguage: $<HTMLSelectElement>("transcript-language").value as TranscriptLanguage,
    whisperModel: selectedWhisperModel(),
    transcriptTerms: activeTerms()?.terms.trim() || undefined,
    transcriptTermList: activeTerms()?.name,
    transcriptSubtitles: $<HTMLInputElement>("transcript-subtitles").checked
  };
}

function readConcurrency(): number {
  const value = Number($<HTMLSelectElement>("concurrency").value);
  if (!Number.isInteger(value) || value < 0 || value > 8) return 1;
  return value;
}

function effectiveSettings(item: BatchItem): CompressionSettings {
  if (item.status !== "queued" || batchRunning) return item.settings;
  const form = readSettings();
  return { ...form, targetMb: item.targetOverridden ? item.settings.targetMb : form.targetMb };
}

function validateForStart(settings: CompressionSettings): string | null {
  if (settings.mode === "compress") {
    const targetMb = Number($<HTMLInputElement>("target-mb").value);
    if (!Number.isFinite(targetMb) || targetMb <= 0) return "Vul een doelgrootte groter dan 0 MB in.";
  }
  if (settings.mode === "transcribe") return whisperProblem();
  const concurrency = readConcurrency();
  if (!Number.isInteger(concurrency) || concurrency < 0 || concurrency > 8) return "Gelijktijdige taken moeten Auto of 1–8 zijn.";
  if (settings.videoCodec === "h265" && (!ffmpegStatusCache?.available || !ffmpegStatusCache.codecs.h265)) {
    return "H.265 is niet beschikbaar in de huidige FFmpeg-installatie. Kies H.264.";
  }
  const preference = settings.encoderPreference ?? "auto";
  const hardware = ffmpegStatusCache?.hardware;
  if (preference === "nvidia" && !(hardware?.nvidia.h264 || hardware?.nvidia.h265)) {
    return "NVIDIA NVENC is niet beschikbaar. Kies Automatisch of CPU.";
  }
  if (preference === "amd" && !(hardware?.amd.h264 || hardware?.amd.h265)) {
    return "AMD AMF is niet beschikbaar. Kies Automatisch of CPU.";
  }
  if (preference === "intel" && !(hardware?.intel.h264 || hardware?.intel.h265)) {
    return "Intel Quick Sync is niet beschikbaar. Kies Automatisch of CPU.";
  }
  return null;
}

function localSummary(): { queued: number; running: number; completed: number; failed: number; cancelled: number } {
  const summary = { queued: 0, running: 0, completed: 0, failed: 0, cancelled: 0 };
  for (const item of items.values()) summary[item.status]++;
  return summary;
}

function batchPercent(): number {
  if (!items.size) return 0;
  let total = 0;
  for (const item of items.values()) {
    if (item.status === "completed" || item.status === "failed" || item.status === "cancelled") total += 100;
    else if (item.status === "running") total += Math.max(0, Math.min(100, item.progress.percent));
  }
  return Math.round(total / items.size);
}

function matchesFilter(item: BatchItem): boolean {
  if (queueFilter === "active") return item.status === "queued" || item.status === "running";
  if (queueFilter === "done") return item.status === "completed";
  if (queueFilter === "problem") return item.status === "failed" || item.status === "cancelled";
  return true;
}

function savingLabel(result: CompressionResult): { text: string; tone: "ok" | "warn" } {
  if (isTranscript(result)) return { text: wordLabel(result.wordCount), tone: "ok" };
  if (result.originalBytes <= 0) return { text: "—", tone: "ok" };
  const ratio = 1 - result.outputBytes / result.originalBytes;
  const text = `${Math.abs(ratio * 100).toFixed(1)}%`;
  return ratio >= 0 ? { text: `${text} kleiner`, tone: "ok" } : { text: `${text} groter`, tone: "warn" };
}

function wordLabel(count: number | undefined): string {
  if (count == null) return "Tekst";
  return `${count.toLocaleString("nl-BE")} woord${count === 1 ? "" : "en"}`;
}

function bytesSaved(item: BatchItem): number {
  return item.result && !isTranscript(item.result) ? item.result.originalBytes - item.result.outputBytes : 0;
}

function noteFor(item: BatchItem, settings: CompressionSettings): { text: string; tone: string } {
  if (item.error && item.status !== "cancelled") return { text: item.error, tone: "error" };
  const message = item.progress.message ?? "";
  if (item.status === "running") {
    const speed = item.progress.speed && item.progress.speed !== "N/A" ? item.progress.speed.replace(/\s+/g, "") : "";
    // Most useful first: the name column truncates long text.
    const parts = [formatEta(item.progress.etaSeconds), speed ? `snelheid ${speed}` : "", message];
    return { text: parts.filter(Boolean).join(" · "), tone: "" };
  }
  if (item.status === "completed" && item.result) {
    const seconds = item.result.performance?.totalMs ? item.result.performance.totalMs / 1000 : 0;
    const where = fileName(item.result.outputPath);
    return { text: seconds ? `${where} · klaar in ${formatDuration(seconds)}` : where, tone: "" };
  }
  if (message && message !== STATUS_LABEL[item.status] && message !== "Wachtend") {
    return { text: message, tone: item.status === "failed" ? "error" : "" };
  }
  if (item.status === "queued" && settings.mode === "transcribe" && item.metadata.duration > 0 && !item.metadata.audioCodec) {
    return { text: "Geen geluidsspoor: er valt niets te transcriberen.", tone: "warn" };
  }
  if (item.status === "queued" && settings.mode === "compress" && item.metadata.size > 0 && settings.targetMb * 1_000_000 >= item.metadata.size) {
    return { text: "Al kleiner dan de limiet: wordt alleen naar MP4 gekopieerd.", tone: "warn" };
  }
  const facts = [
    item.metadata.width ? `${item.metadata.width}×${item.metadata.height}` : "",
    item.metadata.duration ? formatDuration(item.metadata.duration) : "",
    item.metadata.size ? formatBytes(item.metadata.size) : ""
  ].filter(Boolean);
  return { text: facts.join(" · "), tone: "" };
}

function showAction(row: HTMLElement, action: string, visible: boolean): void {
  row.querySelector<HTMLButtonElement>(`[data-action="${action}"]`)?.classList.toggle("hidden", !visible);
}

function createRow(id: string): HTMLElement {
  const row = $<HTMLTemplateElement>("file-row-template").content.firstElementChild!.cloneNode(true) as HTMLElement;
  row.dataset.id = id;
  return row;
}

function patchRow(row: HTMLElement, item: BatchItem): void {
  const settings = effectiveSettings(item);
  row.dataset.status = item.status;
  row.classList.toggle("hidden", !matchesFilter(item));
  row.classList.toggle("selected", selectedId === item.id);
  const name = row.querySelector<HTMLElement>(".file-name")!;
  name.textContent = fileName(item.inputPath);
  name.title = item.inputPath;


  const targetCell = row.querySelector<HTMLElement>(".col-target")!;
  targetCell.classList.toggle("hidden", settings.mode !== "compress");
  const input = row.querySelector<HTMLInputElement>(".item-target")!;
  const nextTarget = String(settings.targetMb);
  if (document.activeElement !== input && input.value !== nextTarget) input.value = nextTarget;
  input.disabled = item.status !== "queued" || batchRunning;
  row.querySelector(".override-tag")?.classList.toggle("hidden", !(item.targetOverridden && item.status === "queued" && settings.mode === "compress"));

  const chip = row.querySelector<HTMLElement>(".status-chip")!;
  chip.textContent = STATUS_LABEL[item.status];
  chip.className = `status-chip ${item.status}`;

  const percent = item.status === "completed" ? 100 : Math.max(0, Math.min(100, item.progress.percent));
  const fill = row.querySelector<HTMLElement>(".progress-fill")!;
  fill.style.width = `${percent}%`;
  fill.className = `progress-fill ${item.status}`;
  row.querySelector(".progress-percent")!.textContent = item.status === "running" ? `${Math.round(percent)}%` : "";
  row.querySelector(".progress.mini")?.classList.toggle("hidden", item.status === "queued" || (item.status !== "running" && item.status !== "completed" && percent === 0));

  row.querySelector(".result-size")!.textContent = item.result ? formatBytes(item.result.outputBytes) : "—";
  row.querySelector(".col-result")!.setAttribute("title", item.result ? `Origineel ${formatBytes(item.result.originalBytes)}` : "");
  const saving = row.querySelector<HTMLElement>(".col-saving")!;
  if (item.result) {
    const label = savingLabel(item.result);
    saving.textContent = label.text;
    saving.className = `col-saving ${label.tone}`;
  } else {
    saving.textContent = "";
    saving.className = "col-saving";
  }

  const note = noteFor(item, settings);
  const noteElement = row.querySelector<HTMLElement>(".file-note")!;
  noteElement.textContent = note.text;
  noteElement.className = `file-note muted ${note.tone}`.trim();

  showAction(row, "cancel", batchRunning && (item.status === "queued" || item.status === "running"));
  showAction(row, "retry", item.status === "failed" || item.status === "cancelled");
  showAction(row, "open", Boolean(item.result));
  const openButton = row.querySelector<HTMLButtonElement>('[data-action="open"]');
  if (openButton) {
    const transcript = isTranscript(item.result);
    row.classList.toggle("is-transcript", transcript);
    const label = transcript ? "Openen" : "Afspelen";
    if (openButton.title !== label) {
      openButton.title = label;
      openButton.setAttribute("aria-label", label);
    }
  }
  showAction(row, "reveal", Boolean(item.result));
  showAction(row, "save", Boolean(item.result));
  showAction(row, "remove", item.status !== "running");
}

function renderQueue(): void {
  const list = $("file-list");
  const seen = new Set<string>();
  for (const item of items.values()) {
    seen.add(item.id);
    let row = list.querySelector<HTMLElement>(`tr[data-id="${CSS.escape(item.id)}"]`);
    if (!row) {
      row = createRow(item.id);
      list.append(row);
    }
    patchRow(row, item);
  }
  for (const row of Array.from(list.querySelectorAll<HTMLElement>("tr[data-id]"))) {
    if (!seen.has(row.dataset.id ?? "")) row.remove();
  }
  const ordered = [...items.values()].flatMap((item) => {
    const row = list.querySelector(`tr[data-id="${CSS.escape(item.id)}"]`);
    return row ? [row] : [];
  });
  const current = Array.from(list.querySelectorAll("tr[data-id]"));
  if (current.length !== ordered.length || current.some((row, index) => row !== ordered[index])) {
    for (const row of ordered) list.append(row);
  }
  const visible = [...items.values()].some(matchesFilter);
  $("files-section").classList.toggle("hidden", items.size === 0);
  $("filter-empty").classList.toggle("hidden", items.size === 0 || visible);
  $("drop-zone").classList.toggle("compact", items.size > 0);
  const bytes = [...items.values()].reduce((total, item) => total + (item.metadata.size || 0), 0);
  $("file-count").textContent = bytes ? `${formatBytes(bytes)} in totaal` : "";
  renderSummary();
  renderDetails();
}

function renderSummary(): void {
  const summary = localSummary();
  const saved = [...items.values()].reduce((total, item) => total + bytesSaved(item), 0);
  const counts: Array<[number, string]> = [
    [summary.running, "bezig"], [summary.queued, "wachtend"], [summary.completed, "klaar"],
    [summary.failed, "mislukt"], [summary.cancelled, "geannuleerd"]
  ];
  const parts = counts.filter(([count]) => count > 0).map(([count, label]) => `${count} ${label}`);
  if (saved > 0) parts.push(`${formatBytes(saved)} bespaard`);
  else if (saved < 0) parts.push(`${formatBytes(-saved)} groter`);
  const percentText = batchRunning ? `${batchPercent()}% · ` : "";
  const text = items.size ? `${percentText}${parts.join(" · ")}` : "Voeg video’s toe om te beginnen.";
  const key = `${text}:${items.size}`;
  if (key !== summaryKey) {
    summaryKey = key;
    $("batch-summary").textContent = text;
  }
  const percent = batchPercent();
  $("batch-progress-bar").style.width = `${percent}%`;
  $("batch-progress-bar").parentElement?.setAttribute("aria-valuenow", String(percent));
  const labels: Record<QueueFilter, string> = {
    all: `Alles ${items.size}`,
    active: `Actief ${summary.queued + summary.running}`,
    done: `Klaar ${summary.completed}`,
    problem: `Probleem ${summary.failed + summary.cancelled}`
  };
  document.querySelectorAll<HTMLButtonElement>("[data-filter]").forEach((button) => {
    const filter = button.dataset.filter as QueueFilter;
    button.textContent = labels[filter];
    button.setAttribute("aria-pressed", filter === queueFilter ? "true" : "false");
  });
  syncActions(summary);
}

function syncActions(summary = localSummary()): void {
  const start = $<HTMLButtonElement>("compress-button");
  start.textContent = batchRunning ? "Bezig…" : summary.queued > 1 ? `Start (${summary.queued})` : "Start";
  let reason = "";
  if (addingFiles) reason = "Bestanden worden geanalyseerd…";
  else if (ffmpegState === "checking") reason = "Even geduld…";
  else if (!ffmpegReady) reason = "Open Instellingen om het video-hulpmiddel te installeren.";
  else if (!summary.queued) reason = items.size ? "Geen wachtende bestanden." : "";
  const transcribeBlocked = currentMode() === "transcribe" ? whisperProblem() : null;
  if (!reason && transcribeBlocked) reason = transcribeBlocked;
  start.disabled = batchRunning || addingFiles || !ffmpegReady || summary.queued === 0 || Boolean(transcribeBlocked);
  const hint = $("start-hint");
  if (batchRunning) {
    hint.textContent = `${summary.running} bezig${summary.queued ? ` · ${summary.queued} in wachtrij` : ""}`;
    hint.classList.remove("hidden");
  } else if (reason) {
    hint.textContent = reason;
    hint.classList.remove("hidden");
  } else {
    hint.textContent = "";
    hint.classList.add("hidden");
  }
  $("cancel-button").classList.toggle("hidden", !batchRunning);
  $<HTMLButtonElement>("clear-button").disabled = batchRunning || ![...items.values()].some((item) => item.status !== "running");
  $<HTMLButtonElement>("clear-completed").disabled = summary.completed === 0;
  $<HTMLButtonElement>("retry-failed").disabled = summary.failed + summary.cancelled === 0;
  const overrides = [...items.values()].some((item) => item.status === "queued" && item.targetOverridden);
  $("reset-targets").classList.toggle("hidden", !overrides || currentMode() !== "compress");
  $<HTMLButtonElement>("reset-targets").disabled = batchRunning;
}

function updateModeUi(): void {
  const mode = currentMode();
  const converting = mode === "convert";
  const transcribing = mode === "transcribe";
  $("target-mb-field").classList.toggle("hidden", mode !== "compress");
  $("audio-field").classList.toggle("hidden", mode !== "compress");
  $("keep-audio-field").classList.toggle("hidden", mode !== "compress");
  $("codec-field").classList.toggle("hidden", converting);
  $("convert-note").classList.add("hidden");
  $("advanced-toggle").classList.toggle("hidden", mode !== "compress");
  $("language-field").classList.toggle("hidden", !transcribing);
  $("model-field").classList.toggle("hidden", !transcribing);
  $("terms-field").classList.toggle("hidden", !transcribing);
  $("subtitles-field").classList.toggle("hidden", !transcribing);
  $("file-list").closest("table")?.classList.toggle("convert-mode", converting);
  $("file-list").closest("table")?.classList.toggle("transcribe-mode", transcribing);
  renderWhisperInline();
  syncActions();
  renderQueue();
}

function syncSettingsMirrors(fromConverter: boolean): void {
  const pairs: Array<[string, string]> = [
    ["target-mb", "settings-target-mb"],
    ["audio-bitrate", "settings-audio"],
    ["video-codec", "settings-codec"],
    ["encoder-preference", "settings-encoder"],
    ["preset", "settings-preset"],
    ["concurrency", "settings-concurrency"],
    ["resolution", "settings-resolution"],
    ["framerate", "settings-framerate"]
  ];
  for (const [a, b] of pairs) {
    const source = $<HTMLInputElement | HTMLSelectElement>(fromConverter ? a : b);
    const target = $<HTMLInputElement | HTMLSelectElement>(fromConverter ? b : a);
    if (document.activeElement !== target) target.value = source.value;
  }
  const keepSource = $<HTMLInputElement>(fromConverter ? "keep-audio" : "settings-keep-audio");
  const keepTarget = $<HTMLInputElement>(fromConverter ? "settings-keep-audio" : "keep-audio");
  keepTarget.checked = keepSource.checked;
}

function savePreferences(): void {
  const theme = document.querySelector<HTMLInputElement>('input[name="theme"]:checked')?.value as ThemePreference | undefined;
  const preferences: Preferences = {
    mode: currentMode(),
    transcriptLanguage: generalLanguage,
    whisperModel: selectedWhisperModel(),
    termLists,
    activeTermList,
    transcriptSubtitles: $<HTMLInputElement>("transcript-subtitles").checked,
    targetMb: Number($<HTMLInputElement>("target-mb").value) || 50,
    concurrency: readConcurrency(),
    audioBitrate: $<HTMLSelectElement>("audio-bitrate").value,
    videoCodec: $<HTMLSelectElement>("video-codec").value,
    encoderPreference: $<HTMLSelectElement>("encoder-preference").value,
    preset: $<HTMLSelectElement>("preset").value,
    resolution: $<HTMLSelectElement>("resolution").value,
    frameRate: $<HTMLSelectElement>("framerate").value,
    keepAudio: $<HTMLInputElement>("keep-audio").checked,
    advanced: $<HTMLDetailsElement>("advanced-toggle").open,
    theme: theme ?? "system"
  };
  localStorage.setItem(STORAGE_KEY, JSON.stringify(preferences));
}

function setSelect(id: string, value: string | undefined): void {
  if (!value) return;
  const select = $<HTMLSelectElement>(id);
  if (Array.from(select.options).some((option) => option.value === value)) select.value = value;
}

function applyTheme(theme: ThemePreference): void {
  document.body.dataset.theme = theme;
  const input = document.querySelector<HTMLInputElement>(`input[name="theme"][value="${theme}"]`);
  if (input) input.checked = true;
  void getApi().setThemeSource(theme).catch(() => undefined);
}

function sanitizePreferences(raw: string | null): Preferences | null {
  if (!raw) return null;
  try {
    const value = JSON.parse(raw) as Preferences;
    if (!value || typeof value !== "object") return null;
    const preferences: Preferences = {};
    if (value.mode === "compress" || value.mode === "convert" || value.mode === "transcribe") preferences.mode = value.mode;
    if (value.transcriptLanguage === "auto" || (typeof value.transcriptLanguage === "string" && value.transcriptLanguage in LANGUAGE_LABEL)) {
      preferences.transcriptLanguage = value.transcriptLanguage;
    }
    if (value.whisperModel === "base" || value.whisperModel === "small" || value.whisperModel === "large-v3-turbo" || value.whisperModel === "large-v3") preferences.whisperModel = value.whisperModel;
    if (typeof value.transcriptSubtitles === "boolean") preferences.transcriptSubtitles = value.transcriptSubtitles;
    const terms = readTermLists(value);
    preferences.termLists = terms.lists;
    preferences.activeTermList = terms.active;
    if (typeof value.targetMb === "number" && Number.isFinite(value.targetMb) && value.targetMb > 0) preferences.targetMb = value.targetMb;
    if (typeof value.concurrency === "number" && Number.isFinite(value.concurrency)) {
      preferences.concurrency = Math.min(8, Math.max(0, Math.round(value.concurrency)));
    }
    if (value.audioBitrate === "48" || value.audioBitrate === "64" || value.audioBitrate === "96"
      || value.audioBitrate === "128" || value.audioBitrate === "160" || value.audioBitrate === "192") {
      preferences.audioBitrate = value.audioBitrate;
    }
    if (value.videoCodec === "h264" || value.videoCodec === "h265") preferences.videoCodec = value.videoCodec;
    if (value.encoderPreference === "auto" || value.encoderPreference === "cpu" || value.encoderPreference === "nvidia"
      || value.encoderPreference === "intel" || value.encoderPreference === "amd") {
      preferences.encoderPreference = value.encoderPreference;
    }
    if (value.preset === "ultrafast" || value.preset === "veryfast" || value.preset === "faster"
      || value.preset === "fast" || value.preset === "medium" || value.preset === "slow") {
      preferences.preset = value.preset;
    }
    if (value.resolution === "original" || value.resolution === "1080p" || value.resolution === "720p" || value.resolution === "480p") {
      preferences.resolution = value.resolution;
    }
    if (value.frameRate === "original" || value.frameRate === "24" || value.frameRate === "25" || value.frameRate === "30" || value.frameRate === "60") {
      preferences.frameRate = value.frameRate;
    }
    if (typeof value.keepAudio === "boolean") preferences.keepAudio = value.keepAudio;
    if (typeof value.advanced === "boolean") preferences.advanced = value.advanced;
    if (value.theme === "system" || value.theme === "light" || value.theme === "dark") preferences.theme = value.theme;
    return preferences;
  } catch {
    return null;
  }
}

function sanitizeHistory(raw: string | null): HistoryEntry[] {
  if (!raw) return [];
  try {
    const parsed = JSON.parse(raw) as unknown;
    if (!Array.isArray(parsed)) return [];
    const entries: HistoryEntry[] = [];
    for (const entry of parsed) {
      if (!entry || typeof entry !== "object") continue;
      const candidate = entry as Partial<HistoryEntry>;
      if (typeof candidate.id !== "string" || typeof candidate.inputPath !== "string") continue;
      if (typeof candidate.finishedAt !== "string") continue;
      if (candidate.status !== "completed" && candidate.status !== "failed" && candidate.status !== "cancelled") continue;
      if (typeof candidate.originalBytes !== "number" || !Number.isFinite(candidate.originalBytes)) continue;
      entries.push({
        id: candidate.id,
        inputPath: candidate.inputPath,
        outputPath: typeof candidate.outputPath === "string" ? candidate.outputPath : null,
        finishedAt: candidate.finishedAt,
        originalBytes: candidate.originalBytes,
        outputBytes: typeof candidate.outputBytes === "number" && Number.isFinite(candidate.outputBytes) ? candidate.outputBytes : null,
        status: candidate.status,
        error: typeof candidate.error === "string" ? candidate.error : undefined,
        durationSeconds: typeof candidate.durationSeconds === "number" && Number.isFinite(candidate.durationSeconds)
          ? candidate.durationSeconds
          : null
      });
      if (entries.length >= 200) break;
    }
    return entries;
  } catch {
    return [];
  }
}

function loadPreferences(): void {
  loadPreferencesInto();
  // Also on a first start or unreadable preferences: the course list must show "Geen" and "Nieuw vak".
  renderTermLists();
}

function loadPreferencesInto(): void {
  try {
    const preferences = sanitizePreferences(localStorage.getItem(STORAGE_KEY));
    if (!preferences) {
      applyTheme("system");
      return;
    }
    generalLanguage = preferences.transcriptLanguage ?? "auto";
    setSelect("whisper-model", preferences.whisperModel);
    termLists = preferences.termLists ?? [];
    activeTermList = preferences.activeTermList ?? "";
    if (typeof preferences.transcriptSubtitles === "boolean") $<HTMLInputElement>("transcript-subtitles").checked = preferences.transcriptSubtitles;
    if (preferences.mode) {
      const input = document.querySelector<HTMLInputElement>(`input[name="processing-mode"][value="${preferences.mode}"]`);
      if (input) input.checked = true;
    }
    if (typeof preferences.targetMb === "number" && preferences.targetMb > 0) $<HTMLInputElement>("target-mb").value = String(preferences.targetMb);
    if (typeof preferences.concurrency === "number") {
      setSelect("concurrency", String(preferences.concurrency));
    }
    setSelect("audio-bitrate", preferences.audioBitrate);
    setSelect("video-codec", preferences.videoCodec);
    setSelect("encoder-preference", preferences.encoderPreference);
    setSelect("preset", preferences.preset);
    setSelect("resolution", preferences.resolution);
    setSelect("framerate", preferences.frameRate);
    if (typeof preferences.keepAudio === "boolean") $<HTMLInputElement>("keep-audio").checked = preferences.keepAudio;
    if (typeof preferences.advanced === "boolean") $<HTMLDetailsElement>("advanced-toggle").open = preferences.advanced;
    applyTheme(preferences.theme === "light" || preferences.theme === "dark" ? preferences.theme : "system");
    syncSettingsMirrors(true);
  } catch {
    localStorage.removeItem(STORAGE_KEY);
    applyTheme("system");
  }
}

function loadHistory(): void {
  historyEntries.length = 0;
  try {
    const entries = sanitizeHistory(localStorage.getItem(HISTORY_KEY));
    historyEntries.push(...entries);
    if (localStorage.getItem(HISTORY_KEY) && entries.length === 0) localStorage.removeItem(HISTORY_KEY);
  } catch {
    localStorage.removeItem(HISTORY_KEY);
  }
}

function saveHistory(): void {
  localStorage.setItem(HISTORY_KEY, JSON.stringify(historyEntries.slice(0, 200)));
}

function pushHistory(item: BatchItem): void {
  if (item.status !== "completed" && item.status !== "failed" && item.status !== "cancelled") return;
  if (item.status === "completed" && !item.result?.outputPath) return;
  const entry: HistoryEntry = {
    id: `${item.id}-${item.status}-${item.result?.outputPath ?? item.error ?? "done"}`,
    inputPath: item.inputPath,
    outputPath: item.result?.outputPath ?? null,
    finishedAt: new Date().toISOString(),
    originalBytes: item.metadata.size || item.result?.originalBytes || 0,
    outputBytes: item.result?.outputBytes ?? null,
    status: item.status,
    error: item.error,
    durationSeconds: item.metadata.duration || null
  };
  if (historyEntries.some((existing) => existing.id === entry.id)) return;
  historyEntries.unshift(entry);
  if (historyEntries.length > 200) historyEntries.length = 200;
  saveHistory();
  renderHistory();
}

function renderHistory(): void {
  const list = $("history-list");
  list.replaceChildren();
  $("history-empty").classList.toggle("hidden", historyEntries.length > 0);
  $("history-table").classList.toggle("hidden", historyEntries.length === 0);
  $<HTMLButtonElement>("history-clear").disabled = historyEntries.length === 0;
  for (const entry of historyEntries) {
    const tr = document.createElement("tr");
    const ratio = entry.outputBytes != null && entry.originalBytes > 0 ? 1 - entry.outputBytes / entry.originalBytes : null;
    const transcript = Boolean(entry.outputPath?.toLowerCase().endsWith(".txt"));
    const saving = transcript ? "Transcript" : ratio == null ? "—" : `${Math.abs(ratio * 100).toFixed(1)}% ${ratio >= 0 ? "kleiner" : "groter"}`;
    const cell = (text: string, title?: string): HTMLTableCellElement => {
      const td = document.createElement("td");
      td.textContent = text;
      if (title) td.title = title;
      return td;
    };
    const nameCell = document.createElement("td");
    nameCell.title = entry.inputPath;
    const strong = document.createElement("strong");
    strong.textContent = fileName(entry.inputPath);
    nameCell.append(strong);
    const statusCell = document.createElement("td");
    const chip = document.createElement("span");
    chip.className = `status-chip ${entry.status}`;
    chip.textContent = STATUS_LABEL[entry.status];
    statusCell.append(chip);
    const actionCell = document.createElement("td");
    actionCell.className = "col-actions";
    tr.append(
      nameCell,
      cell(new Date(entry.finishedAt).toLocaleString("nl-BE", { dateStyle: "short", timeStyle: "short" })),
      cell(formatBytes(entry.originalBytes)),
      cell(entry.outputBytes != null ? formatBytes(entry.outputBytes) : "—"),
      cell(saving),
      statusCell,
      actionCell
    );
    const actions = tr.querySelector(".col-actions")!;
    if (entry.outputPath) {
      const openBtn = document.createElement("button");
      openBtn.className = "btn text";
      openBtn.type = "button";
      openBtn.textContent = transcript ? "Openen" : "Afspelen";
      openBtn.onclick = () => { void getApi().openFile(entry.outputPath!).then((error) => { if (error) toast(error, "error"); }); };
      const revealBtn = document.createElement("button");
      revealBtn.className = "btn text";
      revealBtn.type = "button";
      revealBtn.textContent = "In map";
      revealBtn.onclick = () => { void getApi().showInFolder(entry.outputPath!); };
      actions.append(openBtn, revealBtn);
    } else {
      actions.textContent = entry.error ? (entry.error.length > 48 ? `${entry.error.slice(0, 47)}…` : entry.error) : "—";
      if (entry.error) (actions as HTMLElement).title = entry.error;
    }
    list.append(tr);
  }
}

function renderDetails(): void {
  const empty = $("detail-empty");
  const body = $("detail-body");
  const item = selectedId ? items.get(selectedId) : null;
  if (!item) {
    empty.classList.remove("hidden");
    body.classList.add("hidden");
    body.replaceChildren();
    return;
  }
  empty.classList.add("hidden");
  body.classList.remove("hidden");
  const rows: Array<[string, string]> = [
    ["Bestand", fileName(item.inputPath)],
    ["Grootte", formatBytes(item.metadata.size)],
    ["Duur", formatDuration(item.metadata.duration)],
    ["Beeld", item.metadata.width ? `${item.metadata.width}×${item.metadata.height}` : "—"],
  ];
  if (item.metadata.videoCodec && item.metadata.videoCodec !== "onbekend") {
    rows.splice(4, 0, ["Codec", `${item.metadata.videoCodec}${item.metadata.audioCodec ? ` / ${item.metadata.audioCodec}` : " / geen geluid"}`]);
  }
  if (item.metadata.frameRate > 0) rows.splice(4, 0, ["Beelden/sec", String(Math.round(item.metadata.frameRate * 100) / 100)]);
  if (item.status === "running") {
    rows.push(["Voortgang", `${Math.round(item.progress.percent)}%${item.progress.etaSeconds != null ? ` · ${formatEta(item.progress.etaSeconds)}` : ""}`]);
    if (item.progress.encoderLabel) rows.push(["Encoder", item.progress.encoderLabel]);
  }
  if (item.result && isTranscript(item.result)) {
    rows.push(["Resultaat", wordLabel(item.result.wordCount)]);
    if (item.result.detectedLanguage) {
      rows.push(["Taal", LANGUAGE_LABEL[item.result.detectedLanguage] ?? item.result.detectedLanguage.toUpperCase()]);
    }
    const corrections = item.result.termCorrections ? `${item.result.termCorrections} keer verbeterd` : "";
    if (item.result.settings.transcriptTermList) {
      rows.push(["Vaktermen", `${item.result.settings.transcriptTermList} · ${corrections || "niets verbeterd"}`]);
    } else if (corrections) rows.push(["Vaktermen", corrections]);
    rows.push(["Opgeslagen als", item.result.outputPath]);
    if (item.result.subtitlePath) rows.push(["Ondertitels", item.result.subtitlePath]);
    if (item.result.performance) rows.push(["Verwerkingstijd", formatDuration(item.result.performance.totalMs / 1000)]);
  } else if (item.result) {
    rows.push(
      ["Resultaat", formatBytes(item.result.outputBytes)],
      ["Besparing", savingLabel(item.result).text],
      ["Opgeslagen als", item.result.outputPath]
    );
    const performance = item.result.performance;
    if (performance) {
      rows.push(["Encoder", `${performance.encoderLabel}${performance.fellBackToCpu ? " (terugval)" : ""}`]);
      rows.push(["Verwerkingstijd", formatDuration(performance.totalMs / 1000)]);
    }
  }
  if (item.error) rows.push(["Fout", item.error]);
  body.replaceChildren(...rows.flatMap(([dt, dd]) => {
    const term = document.createElement("dt");
    term.textContent = dt;
    const def = document.createElement("dd");
    def.textContent = dd;
    return [term, def];
  }));
}

function selectItem(id: string | null): void {
  selectedId = id;
  renderQueue();
}

function navigate(page: PageId): void {
  currentPage = page;
  document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((button) => {
    const active = button.dataset.page === page;
    button.classList.toggle("active", active);
    button.setAttribute("aria-selected", active ? "true" : "false");
  });
  document.querySelectorAll<HTMLElement>(".page").forEach((panel) => {
    const active = panel.dataset.pagePanel === page;
    panel.classList.toggle("active", active);
    panel.hidden = !active;
  });
  $("page-title").textContent = PAGE_COPY[page].title;
  const subtitle = $("page-subtitle");
  subtitle.textContent = PAGE_COPY[page].subtitle;
  subtitle.classList.toggle("hidden", !PAGE_COPY[page].subtitle);
  $("converter-action-bar").classList.toggle("hidden", page !== "converter");
  if (page === "about") renderAbout();
  if (page === "history") renderHistory();
}

function hardwareSummary(): string {
  const hw = ffmpegStatusCache?.hardware;
  if (!ffmpegStatusCache?.available || !hw) return "—";
  const gpu: string[] = [];
  if (hw.nvidia.h264 || hw.nvidia.h265) gpu.push("NVIDIA");
  if (hw.amd.h264 || hw.amd.h265) gpu.push("AMD");
  if (hw.intel.h264 || hw.intel.h265) gpu.push("Intel");
  return gpu.length ? gpu.join(", ") : "Alleen processor";
}

function renderAbout(): void {
  const list = $("about-list");
  const rows: Array<[string, string]> = [
    ["App", appInfo?.name ?? "Video Compressor"],
    ["Versie", appInfo?.version ?? "—"],
    ["Updates", latestUpdate?.message ?? "—"],
    ["Video-hulpmiddel", ffmpegStatusCache?.available ? "Klaar" : (ffmpegStatusCache?.message ?? "—")],
    ["FFmpeg-locatie", ffmpegStatusCache?.location ?? (ffmpegStatusCache?.available ? "Systeem" : "—")],
    ["Versnelling", hardwareSummary()],
    ["Spraakherkenning", whisperStatusCache?.binary
      ? ((Object.keys(WHISPER_MODEL_COPY) as WhisperModelId[]).filter((id) => whisperStatusCache?.models[id]).map((id) => WHISPER_MODEL_COPY[id].label).join(", ") || "Geen model")
        + (whisperStatusCache.cuda && whisperStatusCache.nvidiaGpu ? " · NVIDIA" : "")
      : "Niet geïnstalleerd"],
    ["Electron", appInfo?.electron ?? "—"],
    ["Sneltoetsen", "Ctrl+O bestanden · Ctrl+Enter start · Delete verwijderen · ↑/↓ kiezen"]
  ];
  list.replaceChildren(...rows.flatMap(([dt, dd]) => {
    const term = document.createElement("dt");
    term.textContent = dt;
    const def = document.createElement("dd");
    def.textContent = dd;
    return [term, def];
  }));
}

async function addFiles(paths: string[]): Promise<void> {
  if (!paths.length) return;
  const unique: string[] = [];
  const existing = new Set([...items.values()].map((item) => item.inputPath.toLowerCase()));
  for (const path of paths) {
    const key = path.toLowerCase();
    if (existing.has(key) || unique.some((candidate) => candidate.toLowerCase() === key)) continue;
    unique.push(path);
  }
  if (!unique.length) {
    toast("Die bestanden staan al in de wachtrij.");
    return;
  }
  let failed = 0;
  addingFiles = true;
  const progress = $("add-progress");
  const selectButton = $<HTMLButtonElement>("select-button");
  selectButton.disabled = true;
  syncActions();
  let index = 0;
  for (const path of unique) {
    index += 1;
    if (unique.length > 1) {
      progress.textContent = `Analyseren ${index} van ${unique.length}: ${fileName(path)}`;
      progress.classList.remove("hidden");
    }
    try {
      const metadata = await getApi().probe(path);
      const id = `${Date.now()}-${Math.random().toString(16).slice(2)}`;
      const item: BatchItem = {
        id,
        inputPath: path,
        metadata,
        settings: readSettings(),
        status: "queued",
        progress: { status: "analyzing", percent: 0, speed: "", etaSeconds: null, bitrate: "", message: "Wachtend" }
      };
      items.set(id, item);
      if (!selectedId) selectedId = id;
    } catch (error) {
      failed += 1;
      const reason = error instanceof Error ? error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, "") : "Bestand kon niet worden gelezen.";
      if (failed <= 3) toast(`${fileName(path)}: ${reason}`, "error");
    }
  }
  addingFiles = false;
  selectButton.disabled = false;
  progress.classList.add("hidden");
  if (failed > 3) toast(`${failed} bestanden konden niet worden gelezen.`, "error");
  const added = unique.length - failed;
  if (added > 0) toast(`${added} bestand${added === 1 ? "" : "en"} toegevoegd.`, "ok");
  renderQueue();
}

function filePaths(transfer: DataTransfer | null): string[] {
  if (!transfer) return [];
  return Array.from(transfer.files)
    .map((file) => {
      try { return getApi().getPathForFile(file); } catch { return (file as File & { path?: string }).path ?? ""; }
    })
    .filter(Boolean);
}

async function startBatch(): Promise<void> {
  const settings = readSettings();
  const problem = validateForStart(settings);
  if (problem) {
    toast(problem, "error");
    return;
  }
  const queued = [...items.values()].filter((item) => item.status === "queued").map((item) => ({
    ...item,
    settings: effectiveSettings(item),
    progress: { status: "analyzing" as const, percent: 0, speed: "", etaSeconds: null, bitrate: "", message: "Wachtend" },
    error: undefined,
    result: undefined
  }));
  if (!queued.length) return;
  for (const item of queued) items.set(item.id, item);
  batchRunning = true;
  lastBatchRuntime = null;
  renderQueue();
  renderWhisperSettings();
  try {
    await getApi().startBatch(queued, readConcurrency());
  } finally {
    batchRunning = false;
    renderQueue();
    renderWhisperSettings();
    const finished = queued.map((item) => items.get(item.id)).filter((item): item is BatchItem => Boolean(item));
    const done = finished.filter((item) => item.status === "completed");
    const failedCount = finished.filter((item) => item.status === "failed").length;
    const saved = done.reduce((total, item) => total + bytesSaved(item), 0);
    const plural = (count: number) => `${count} bestand${count === 1 ? "" : "en"}`;
    const savedText = saved > 0 ? ` · ${formatBytes(saved)} bespaard` : "";
    if (failedCount) toast(`${plural(done.length)} klaar, ${failedCount} mislukt. Bekijk de wachtrij voor details.`, "error");
    else if (done.length) toast(`${plural(done.length)} klaar${savedText}.`, "ok");
    if (done.length || failedCount) {
      notify("Verwerking klaar", failedCount
        ? `${plural(done.length)} klaar, ${failedCount} mislukt.`
        : `${plural(done.length)} klaar${savedText}.`);
    }
  }
}

function applyFfmpegStatus(status: FfmpegStatus): void {
  ffmpegStatusCache = status;
  ffmpegState = status.state;
  ffmpegReady = status.available;
  const panel = $("ffmpeg-panel");
  const chip = $("sidebar-ffmpeg");
  panel.classList.remove("is-ok", "is-bad", "is-wait");
  if (status.state === "checking") {
    panel.classList.add("is-wait");
    chip.dataset.state = "wait";
    chip.textContent = "Controleren…";
  } else if (status.available) {
    panel.classList.add("is-ok");
    chip.dataset.state = "ok";
    chip.textContent = "Klaar";
  } else {
    panel.classList.add("is-bad");
    chip.dataset.state = "error";
    chip.textContent = "Niet gevonden";
  }
  $("ffmpeg-status").textContent = status.state === "checking"
    ? "Bezig met zoeken…"
    : status.available
      ? "Klaar voor gebruik."
      : "Niet gevonden. Klik op Installeren.";
  const locationRow = $("ffmpeg-location-row");
  $("ffmpeg-location").textContent = status.location ?? (status.available ? "Systeem" : "—");
  locationRow.classList.toggle("hidden", !status.available || !status.location);
  const hw = status.hardware ?? { nvidia: { h264: false, h265: false }, intel: { h264: false, h265: false }, amd: { h264: false, h265: false } };
  const gpu: string[] = [];
  if (hw.nvidia.h264 || hw.nvidia.h265) gpu.push("NVIDIA");
  if (hw.amd.h264 || hw.amd.h265) gpu.push("AMD");
  if (hw.intel.h264 || hw.intel.h265) gpu.push("Intel");
  $("ffmpeg-codecs").textContent = status.available
    ? (gpu.length ? `Versnelling: ${gpu.join(", ")}` : "Versnelling: computer")
    : "";
  $("ffmpeg-install").classList.toggle("hidden", status.available || status.state === "checking" || !installing);
  applyCodecAvailability(status);
  applyEncoderAvailability(status);
  syncActions();
  if (status.available) void reprobeQueued();
  if (currentPage === "about") renderAbout();
}

function renderWhisperInline(): void {
  const box = $("whisper-inline");
  const problem = whisperProblem();
  const visible = currentMode() === "transcribe" && (problem !== null || whisperInstalling);
  box.classList.toggle("hidden", !visible);
  if (!visible) return;
  const model = selectedWhisperModel();
  const button = $<HTMLButtonElement>("whisper-inline-install");
  const checking = !whisperStatusCache || whisperStatusCache.state === "checking";
  $("whisper-inline-text").textContent = whisperInstalling
    ? "Spraakherkenning wordt gedownload. Dit hoeft maar één keer."
    : checking
      ? "Spraakherkenning wordt gecontroleerd…"
      : `Transcriberen gebeurt op deze computer. Daarvoor is eenmalig een download van ongeveer ${whisperDownloadMegabytes(model, inlineWantsCuda())} MB nodig.`;
  button.classList.toggle("hidden", whisperInstalling || checking);
  $("whisper-inline-cuda-field").classList.toggle("hidden", whisperInstalling || checking || !cudaOffered());
  button.textContent = whisperStatusCache?.binary
    ? `Model "${WHISPER_MODEL_COPY[model].label}" downloaden`
    : "Spraakherkenning installeren";
  $("whisper-inline-progress-wrap").classList.toggle("hidden", !whisperInstalling);
}

function renderWhisperSettings(): void {
  const status = whisperStatusCache;
  const panel = $("whisper-panel");
  panel.classList.remove("is-ok", "is-bad", "is-wait");
  const model = selectedWhisperModel();
  if (!status || status.state === "checking") {
    panel.classList.add("is-wait");
    $("whisper-status").textContent = "Bezig met zoeken…";
  } else if (status.binary && Object.values(status.models).some(Boolean)) {
    panel.classList.add("is-ok");
    $("whisper-status").textContent = "Klaar voor gebruik.";
  } else {
    panel.classList.add("is-bad");
    $("whisper-status").textContent = status.state === "error" ? status.message : "Niet geïnstalleerd.";
  }
  const pairs: Array<[string, string]> = (Object.keys(WHISPER_MODEL_COPY) as WhisperModelId[]).map((id) => [
    `${WHISPER_MODEL_COPY[id].label} (${WHISPER_MODEL_COPY[id].megabytes} MB)`,
    status?.models[id] ? "Gedownload" : "Niet gedownload"
  ]);
  if (status && status.state !== "checking") {
    pairs.unshift(["Versnelling", status.cuda && status.nvidiaGpu
      ? `${status.nvidiaGpu} (NVIDIA)`
      : status.nvidiaGpu
        ? `Processor · ${status.nvidiaGpu} gevonden, NVIDIA-versie niet geïnstalleerd`
        : "Processor (geen NVIDIA-videokaart gevonden)"]);
  }
  const rows = pairs.flatMap(([dt, dd]) => {
    const term = document.createElement("dt");
    term.textContent = dt;
    const def = document.createElement("dd");
    def.textContent = dd;
    return [term, def];
  });
  $("whisper-models").replaceChildren(...rows);
  const button = $<HTMLButtonElement>("whisper-install-button");
  const ready = Boolean(status?.binary && status.models[model]);
  button.disabled = whisperInstalling || batchRunning || !status || status.state === "checking" || ready;
  button.textContent = ready
    ? `"${WHISPER_MODEL_COPY[model].label}" is geïnstalleerd`
    : `"${WHISPER_MODEL_COPY[model].label}" installeren (${whisperDownloadMegabytes(model)} MB)`;
  $("whisper-install").classList.toggle("hidden", !whisperInstalling);
  const cudaButton = $<HTMLButtonElement>("whisper-cuda-button");
  // Offered once the basics work; before that the converter's first-install checkbox covers it.
  const offerCuda = cudaOffered() && Boolean(status?.binary);
  cudaButton.classList.toggle("hidden", !offerCuda);
  $("whisper-cuda-note").classList.toggle("hidden", !cudaOffered());
  cudaButton.disabled = whisperInstalling || batchRunning;
  cudaButton.textContent = `NVIDIA-versnelling installeren (${WHISPER_CUDA_MEGABYTES} MB)`;
}

function applyWhisperStatus(status: WhisperStatus): void {
  whisperStatusCache = status;
  renderWhisperInline();
  renderWhisperSettings();
  syncActions();
  if (currentPage === "about") renderAbout();
}

function setWhisperInstallProgress(percent: number): void {
  const width = `${Math.max(0, Math.min(100, percent))}%`;
  $("whisper-inline-progress").style.width = width;
  $("whisper-install-progress").style.width = width;
  $("whisper-inline-text").textContent = `Spraakherkenning wordt gedownload… ${Math.round(percent)}%`;
}

function installWhisper(withCuda: boolean): void {
  if (whisperInstalling) return;
  if (batchRunning) {
    toast("Wacht tot de verwerking klaar is.", "error");
    return;
  }
  const model = selectedWhisperModel();
  whisperInstalling = true;
  setWhisperInstallProgress(0);
  renderWhisperInline();
  renderWhisperSettings();
  syncActions();
  void getApi().installWhisper(model, withCuda).then((status) => {
    toast(withCuda && status.cuda
      ? `Spraakherkenning "${WHISPER_MODEL_COPY[model].label}" is klaar, met NVIDIA-versnelling.`
      : `Spraakherkenning "${WHISPER_MODEL_COPY[model].label}" is klaar.`, "ok");
    whisperInstalling = false;
    applyWhisperStatus(status);
  }).catch((error: Error) => {
    whisperInstalling = false;
    toast(error.message.replace(/^Error invoking remote method '[^']+': (Error: )?/, ""), "error");
    renderWhisperInline();
    renderWhisperSettings();
    syncActions();
  });
}

function applyCodecAvailability(status: FfmpegStatus): void {
  for (const id of ["video-codec", "settings-codec"] as const) {
    const select = $<HTMLSelectElement>(id);
    const h265 = Array.from(select.options).find((option) => option.value === "h265");
    if (!h265) continue;
    if (!status.available) {
      h265.disabled = true;
      h265.textContent = "Kleiner bestand (niet beschikbaar)";
    } else if (!status.codecs.h265) {
      h265.disabled = true;
      h265.textContent = "Kleiner bestand (niet beschikbaar)";
    } else {
      h265.disabled = false;
      h265.textContent = "Kleiner bestand";
    }
    if (h265.disabled && select.value === "h265") {
      select.value = "h264";
      if (id === "video-codec") syncSettingsMirrors(true);
      else syncSettingsMirrors(false);
      savePreferences();
    }
  }
}

function applyEncoderAvailability(status: FfmpegStatus): void {
  const hw = status.hardware ?? { nvidia: { h264: false, h265: false }, intel: { h264: false, h265: false }, amd: { h264: false, h265: false } };
  for (const id of ["encoder-preference", "settings-encoder"] as const) {
    const select = $<HTMLSelectElement>(id);
    const setOption = (value: string, enabled: boolean, label: string): void => {
      const option = Array.from(select.options).find((entry) => entry.value === value);
      if (!option) return;
      option.disabled = !enabled;
      option.textContent = label;
    };
    setOption("auto", true, ENCODER_CHOICE_LABEL.auto);
    setOption("cpu", status.available, status.available ? ENCODER_CHOICE_LABEL.cpu : "Computer (niet beschikbaar)");
    setOption("nvidia", Boolean(hw.nvidia.h264 || hw.nvidia.h265), hw.nvidia.h264 || hw.nvidia.h265 ? ENCODER_CHOICE_LABEL.nvidia : "NVIDIA (niet beschikbaar)");
    setOption("intel", Boolean(hw.intel.h264 || hw.intel.h265), hw.intel.h264 || hw.intel.h265 ? ENCODER_CHOICE_LABEL.intel : "Intel (niet beschikbaar)");
    setOption("amd", Boolean(hw.amd.h264 || hw.amd.h265), hw.amd.h264 || hw.amd.h265 ? ENCODER_CHOICE_LABEL.amd : "AMD (niet beschikbaar)");
    const selected = select.options[select.selectedIndex];
    if (selected?.disabled) {
      select.value = "auto";
      if (id === "encoder-preference") syncSettingsMirrors(true);
      else syncSettingsMirrors(false);
      savePreferences();
    }
  }
}

async function reprobeQueued(): Promise<void> {
  if (reprobeRunning || !ffmpegReady) return;
  const pending = [...items.values()].filter((item) => item.status === "queued" && (!item.metadata.duration || !item.metadata.width));
  if (!pending.length) return;
  reprobeRunning = true;
  try {
    for (const item of pending) {
      try {
        const metadata = await getApi().probe(item.inputPath);
        items.set(item.id, { ...item, metadata });
      } catch {
        // Keep placeholder metadata until start-batch rechecks.
      }
    }
    renderQueue();
  } finally {
    reprobeRunning = false;
  }
}

function formatSpeed(bytesPerSecond: number): string {
  if (!Number.isFinite(bytesPerSecond) || bytesPerSecond <= 0) return "";
  return `${formatBytes(bytesPerSecond)}/s`;
}

function updateProgressText(state: UpdateState): string {
  if (state.status !== "downloading") return "";
  if (!state.total) return "Verbinden…";
  const parts = [`${formatBytes(state.transferred)} van ${formatBytes(state.total)}`];
  const speed = formatSpeed(state.bytesPerSecond);
  if (speed) parts.push(speed);
  if (state.bytesPerSecond > 0 && state.total > state.transferred) {
    parts.push(formatEta((state.total - state.transferred) / state.bytesPerSecond));
  }
  return parts.filter(Boolean).join(" · ");
}

function updateKey(state: UpdateState): string {
  return `${state.status}:${state.availableVersion ?? ""}`;
}

function updateTitle(state: UpdateState): string {
  const version = state.availableVersion ? `versie ${state.availableVersion}` : "een nieuwe versie";
  switch (state.status) {
    case "available": return `Nieuwe ${version} beschikbaar`;
    case "downloading": return `Update downloaden (${Math.round(state.percent)}%)`;
    case "downloaded": return state.availableVersion ? `Versie ${state.availableVersion} is klaar` : "Update is klaar";
    case "error": return "Update mislukt";
    default: return "Updates";
  }
}

function updateMessage(state: UpdateState): string {
  if (state.status === "available") return `Je hebt versie ${state.currentVersion}.`;
  if (state.status === "downloading") return "";
  if (state.status === "downloaded") {
    return state.installBlocked
      ? "Herstarten kan na de verwerking, of gebeurt bij afsluiten."
      : "Of sluit de app later: dan wordt ze vanzelf geïnstalleerd.";
  }
  return state.message;
}

function applyUpdateState(state: UpdateState): void {
  const previous = latestUpdate;
  latestUpdate = state;
  const retryable = state.status === "error" && Boolean(state.availableVersion);
  const relevant = state.status === "available" || state.status === "downloading" || state.status === "downloaded" || retryable;
  const panel = $("update-panel");
  panel.classList.toggle("hidden", !relevant || dismissedUpdateKey === updateKey(state));
  panel.dataset.status = state.status;
  $("update-title").textContent = updateTitle(state);
  $("update-status").textContent = updateMessage(state);

  const percent = Math.max(0, Math.min(100, state.percent));
  const downloading = state.status === "downloading";
  for (const prefix of ["update", "settings-update"]) {
    $(`${prefix}-progress-wrap`).classList.toggle("hidden", !downloading);
    $(`${prefix}-progress`).style.width = `${percent}%`;
    $(`${prefix}-progress-text`).textContent = updateProgressText(state);
  }
  $("update-progress").parentElement?.setAttribute("aria-valuenow", String(Math.round(percent)));

  $("update-download").classList.toggle("hidden", state.status !== "available");
  $("update-retry").classList.toggle("hidden", !retryable);
  $("update-install").classList.toggle("hidden", state.status !== "downloaded");
  $<HTMLButtonElement>("update-install").disabled = state.installBlocked;
  $("update-later").textContent = downloading ? "Verbergen" : "Later";

  $("settings-update-status").textContent = state.status === "downloaded" || state.status === "available"
    ? `${updateTitle(state)}. ${updateMessage(state)}`
    : state.message;
  const checked = lastUpdateCheck ? ` · laatst gecontroleerd om ${lastUpdateCheck.toLocaleTimeString("nl-BE", { hour: "2-digit", minute: "2-digit" })}` : "";
  $("settings-update-meta").textContent = `Huidige versie ${state.currentVersion}${checked}`;
  $("settings-update-download").classList.toggle("hidden", state.status !== "available" && !retryable);
  $("settings-update-download").textContent = retryable ? "Opnieuw proberen" : "Downloaden";
  $("settings-update-install").classList.toggle("hidden", state.status !== "downloaded");
  $<HTMLButtonElement>("settings-update-install").disabled = state.installBlocked;
  const checking = state.status === "checking";
  for (const id of ["settings-update-check", "check-updates"]) {
    $<HTMLButtonElement>(id).disabled = checking || downloading || state.status === "disabled";
  }
  $("settings-update-check").textContent = checking ? "Zoeken…" : "Nu controleren";

  const versionButton = $<HTMLButtonElement>("check-updates");
  const hasUpdate = state.status === "available" || state.status === "downloaded" || downloading;
  versionButton.classList.toggle("has-update", hasUpdate);
  versionButton.disabled = checking || state.status === "disabled";
  versionButton.title = state.status === "disabled" ? state.message : hasUpdate ? "Update bekijken" : "Zoeken naar updates";
  $("check-updates-label").textContent = checking
    ? "Zoeken…"
    : downloading
      ? `Update ${Math.round(percent)}%`
      : state.status === "downloaded"
        ? "Herstart voor update"
        : state.availableVersion && state.status === "available"
          ? `Update ${state.availableVersion}`
          : "Updates";

  const notes = state.releaseNotes?.trim() ?? "";
  $("update-notes").textContent = notes;
  $("update-notes-wrap").classList.toggle("hidden", !notes || downloading);

  if (state.status !== "checking" && previous?.status === "checking") lastUpdateCheck = new Date();
  if (state.status === "downloaded" && previous?.status !== "downloaded" && previous) {
    notify("Update klaar", `Versie ${state.availableVersion} is klaar om te installeren.`);
  }
  if (manualUpdateCheck && state.status !== "checking" && previous?.status === "checking") {
    manualUpdateCheck = false;
    if (state.status === "not-available") toast(state.message, "ok");
    else if (state.status === "error") toast(state.message, "error");
  }
  if (appInfo) $("sidebar-version").textContent = `v${appInfo.version}`;
  if (currentPage === "about") renderAbout();
}

getApi().onBatchUpdate((update) => {
  const previous = items.get(update.item.id);
  items.set(update.item.id, update.item);
  if (update.summary.runtime) lastBatchRuntime = update.summary.runtime;
  if (previous && previous.status !== update.item.status && (update.item.status === "completed" || update.item.status === "failed" || update.item.status === "cancelled")) {
    pushHistory(update.item);
  }
  renderQueue();
});

getApi().onBinaryStatus(applyFfmpegStatus);
getApi().onBinaryError((message) => toast(message, "error"));
getApi().onFfmpegInstallProgress((percent) => {
  installing = true;
  $("ffmpeg-install").classList.remove("hidden");
  $("ffmpeg-install-progress").style.width = `${Math.max(0, Math.min(100, percent))}%`;
});
getApi().onUpdateStatus(applyUpdateState);
getApi().onWhisperStatus(applyWhisperStatus);
getApi().onWhisperInstallProgress(setWhisperInstallProgress);

document.querySelectorAll<HTMLButtonElement>(".nav-item").forEach((button) => {
  button.onclick = () => navigate((button.dataset.page as PageId) || "converter");
});

document.querySelectorAll<HTMLInputElement>('input[name="processing-mode"]').forEach((input) => {
  input.addEventListener("change", () => {
    updateModeUi();
    savePreferences();
  });
});

document.querySelectorAll<HTMLInputElement>('input[name="theme"]').forEach((input) => {
  input.addEventListener("change", () => {
    if (!input.checked) return;
    applyTheme(input.value as ThemePreference);
    savePreferences();
  });
});

for (const id of ["target-mb", "audio-bitrate", "video-codec", "encoder-preference", "preset", "concurrency", "resolution", "framerate", "keep-audio"]) {
  $(id).addEventListener("change", () => {
    syncSettingsMirrors(true);
    savePreferences();
    renderQueue();
  });
}
$("advanced-toggle").addEventListener("toggle", () => savePreferences());
$("transcript-terms").addEventListener("input", () => {
  const list = activeTerms();
  if (!list) return;
  list.terms = $<HTMLTextAreaElement>("transcript-terms").value.slice(0, MAX_TERMS_LENGTH);
  renderTermCount();
  savePreferences();
});
$("term-list").addEventListener("change", () => {
  const value = $<HTMLSelectElement>("term-list").value;
  if (value === NEW_TERM_LIST) {
    renderTermLists();
    showNewTermList(true);
    return;
  }
  activeTermList = value.startsWith("list:") ? value.slice(5) : "";
  renderTermLists();
  savePreferences();
});
$("term-list-delete").addEventListener("click", deleteTermList);
$("term-list-add").addEventListener("click", addTermList);
$("term-list-cancel").addEventListener("click", () => showNewTermList(false));
$("term-list-name").addEventListener("keydown", (event) => {
  if (event.key === "Enter") { event.preventDefault(); addTermList(); }
  else if (event.key === "Escape") { event.preventDefault(); showNewTermList(false); }
});
$("transcript-subtitles").addEventListener("change", () => savePreferences());
// Registered before the shared handler below, which saves. With a course chosen the language belongs to it.
$("transcript-language").addEventListener("change", () => {
  const language = $<HTMLSelectElement>("transcript-language").value as TranscriptLanguage;
  const list = activeTerms();
  if (list) list.language = language;
  else generalLanguage = language;
});
for (const id of ["transcript-language", "whisper-model"]) {
  $(id).addEventListener("change", () => {
    savePreferences();
    renderWhisperInline();
    renderWhisperSettings();
    renderQueue();
  });
}
$("whisper-inline-install").onclick = () => installWhisper(inlineWantsCuda());
$("whisper-install-button").onclick = () => installWhisper(false);
$("whisper-cuda-button").onclick = () => installWhisper(true);
$("whisper-inline-cuda").addEventListener("change", renderWhisperInline);

for (const id of ["settings-target-mb", "settings-audio", "settings-codec", "settings-encoder", "settings-preset", "settings-concurrency", "settings-resolution", "settings-framerate", "settings-keep-audio"]) {
  $(id).addEventListener("change", () => {
    syncSettingsMirrors(false);
    savePreferences();
    updateModeUi();
  });
}

$("queue-filters").onclick = (event) => {
  const button = (event.target as HTMLElement).closest<HTMLButtonElement>("[data-filter]");
  if (!button?.dataset.filter) return;
  queueFilter = button.dataset.filter as QueueFilter;
  renderQueue();
};

$("file-list").onclick = (event) => {
  const target = event.target as HTMLElement;
  const row = target.closest<HTMLElement>("tr[data-id]");
  if (!row?.dataset.id) return;
  const item = items.get(row.dataset.id);
  if (!item) return;
  const action = target.closest<HTMLButtonElement>("[data-action]")?.dataset.action;
  if (!action) {
    selectItem(item.id);
    return;
  }
  event.stopPropagation();
  if (action === "cancel") getApi().cancelItem(item.id);
  else if (action === "retry") {
    const form = readSettings();
    items.set(item.id, {
      ...item,
      status: "queued",
      error: undefined,
      result: undefined,
      settings: item.targetOverridden ? { ...form, targetMb: item.settings.targetMb } : form,
      progress: { status: "analyzing", percent: 0, speed: "", etaSeconds: null, bitrate: "", message: "Wachtend" }
    });
    renderQueue();
  } else if (action === "open" && item.result) void getApi().openFile(item.result.outputPath).then((error) => { if (error) toast(error, "error"); });
  else if (action === "reveal" && item.result) void getApi().showInFolder(item.result.outputPath);
  else if (action === "save" && item.result) {
    void getApi().saveCopy(item.result.outputPath).then((path) => { if (path) toast("Kopie opgeslagen.", "ok"); });
  } else if (action === "remove" && item.status !== "running") {
    items.delete(item.id);
    dismissed.add(item.id);
    if (selectedId === item.id) selectedId = null;
    renderQueue();
  }
};

$("file-list").oninput = (event) => {
  const input = event.target as HTMLInputElement;
  if (!(input instanceof HTMLInputElement) || !input.classList.contains("item-target")) return;
  const row = input.closest<HTMLElement>("tr[data-id]");
  const item = row?.dataset.id ? items.get(row.dataset.id) : null;
  if (!item || item.status !== "queued" || batchRunning) return;
  const value = Number(input.value);
  // Ignore half-typed values (empty field while retyping); "change" handles the final value.
  if (!input.value.trim() || !Number.isFinite(value) || value <= 0) return;
  items.set(item.id, {
    ...item,
    targetOverridden: true,
    settings: { ...effectiveSettings(item), targetMb: value }
  });
  renderDetails();
  syncActions();
};

$("file-list").addEventListener("change", (event) => {
  const input = event.target as HTMLInputElement;
  if (!(input instanceof HTMLInputElement) || !input.classList.contains("item-target")) return;
  const value = Number(input.value);
  if (input.value.trim() && Number.isFinite(value) && value > 0) return;
  const row = input.closest<HTMLElement>("tr[data-id]");
  const item = row?.dataset.id ? items.get(row.dataset.id) : null;
  if (item) input.value = String(effectiveSettings(item).targetMb);
  toast("Doelgrootte moet groter zijn dan 0 MB.", "error");
});

$("select-button").onclick = () => { void getApi().selectFiles().then(addFiles); };
$("compress-button").onclick = () => { void startBatch().catch((error: Error) => toast(error.message, "error")); };
$("cancel-button").onclick = () => getApi().cancelBatch();
$("retry-failed").onclick = () => {
  for (const item of items.values()) {
    if (item.status === "failed" || item.status === "cancelled") {
      items.set(item.id, {
        ...item,
        status: "queued",
        error: undefined,
        result: undefined,
        progress: { status: "analyzing", percent: 0, speed: "", etaSeconds: null, bitrate: "", message: "Wachtend" }
      });
    }
  }
  renderQueue();
};
$("clear-completed").onclick = () => {
  for (const [id, item] of items) if (item.status === "completed") items.delete(id);
  if (selectedId && !items.has(selectedId)) selectedId = null;
  renderQueue();
};
$("clear-button").onclick = () => {
  for (const [id, item] of items) if (item.status !== "running") items.delete(id);
  if (selectedId && !items.has(selectedId)) selectedId = null;
  renderQueue();
};
$("reset-targets").onclick = () => {
  let count = 0;
  const globalTarget = Number($<HTMLInputElement>("target-mb").value) || 50;
  for (const item of items.values()) {
    if (item.status === "queued" && item.targetOverridden) {
      items.set(item.id, { ...item, targetOverridden: false, settings: { ...item.settings, targetMb: globalTarget } });
      count += 1;
    }
  }
  toast(count ? `${count} doelgrootte${count === 1 ? "" : "s"} teruggezet.` : "Geen afwijkende doelgroottes.", count ? "ok" : "info");
  renderQueue();
};

$("ffmpeg-recheck").onclick = () => { void getApi().recheckFfmpeg().then(applyFfmpegStatus); };
$("ffmpeg-select").onclick = () => { void getApi().selectFfmpeg().then(applyFfmpegStatus).catch((error: Error) => toast(error.message, "error")); };
$("ffmpeg-install-button").onclick = () => {
  installing = true;
  $("ffmpeg-install").classList.remove("hidden");
  void getApi().installFfmpeg().then((status) => {
    installing = false;
    applyFfmpegStatus(status);
    toast(status.available ? "FFmpeg geïnstalleerd." : status.message, status.available ? "ok" : "error");
  }).catch((error: Error) => {
    installing = false;
    toast(error.message, "error");
  });
};

const runUpdateCheck = () => {
  if (latestUpdate?.status === "disabled") {
    toast(latestUpdate.message);
    return;
  }
  manualUpdateCheck = true;
  dismissedUpdateKey = null;
  void getApi().checkForUpdates().then((state) => {
    applyUpdateState(state);
    // Already-known states (e.g. available) do not pass through "checking".
    if (manualUpdateCheck && state.status !== "checking") {
      manualUpdateCheck = false;
      if (state.status === "not-available") toast(state.message, "ok");
    }
  }).catch((error: Error) => toast(error.message, "error"));
};
const runUpdateDownload = () => {
  dismissedUpdateKey = null;
  void getApi().downloadUpdate().then(applyUpdateState).catch((error: Error) => toast(error.message, "error"));
};
const runUpdateInstall = () => {
  void getApi().installUpdate().then((started) => {
    if (started) {
      $("update-status").textContent = "De app wordt herstart om de update te installeren…";
      toast("Herstarten om de update te installeren…");
    } else if (batchRunning || latestUpdate?.installBlocked) {
      toast("Wacht tot de verwerking klaar is, of stop ze eerst.", "error");
    }
  });
};
$("check-updates").onclick = () => {
  const state = latestUpdate;
  if (state && (state.status === "available" || state.status === "downloading" || state.status === "downloaded")) {
    dismissedUpdateKey = null;
    if (state.status === "downloaded" && !state.installBlocked) {
      runUpdateInstall();
      return;
    }
    navigate("converter");
    applyUpdateState(state);
    return;
  }
  runUpdateCheck();
};
$("settings-update-check").onclick = runUpdateCheck;
$("update-download").onclick = runUpdateDownload;
$("update-retry").onclick = runUpdateDownload;
$("settings-update-download").onclick = runUpdateDownload;
$("update-install").onclick = runUpdateInstall;
$("settings-update-install").onclick = runUpdateInstall;
$("update-later").onclick = () => {
  if (latestUpdate) dismissedUpdateKey = updateKey(latestUpdate);
  $("update-panel").classList.add("hidden");
};
$("history-clear").onclick = () => {
  historyEntries.length = 0;
  saveHistory();
  renderHistory();
};
$("about-copy").onclick = async () => {
  const text = Array.from($("about-list").querySelectorAll("dt")).map((dt, index) => {
    const dd = $("about-list").querySelectorAll("dd")[index];
    return `${dt.textContent}: ${dd?.textContent ?? ""}`;
  }).join("\n");
  try {
    await navigator.clipboard.writeText(text);
    toast("Diagnostiek gekopieerd.", "ok");
  } catch {
    toast("Kopiëren mislukt.", "error");
  }
};

document.addEventListener("keydown", (event) => {
  const target = event.target as HTMLElement | null;
  const typing = Boolean(target?.closest("input, select, textarea"));
  if ((event.ctrlKey || event.metaKey) && event.key.toLowerCase() === "o") {
    event.preventDefault();
    if (!addingFiles) $("select-button").click();
    return;
  }
  if ((event.ctrlKey || event.metaKey) && event.key === "Enter" && currentPage === "converter") {
    event.preventDefault();
    const start = $<HTMLButtonElement>("compress-button");
    if (!start.disabled) start.click();
    return;
  }
  if (typing || currentPage !== "converter") return;
  if (event.key === "Delete" && selectedId) {
    const item = items.get(selectedId);
    if (item && item.status !== "running") {
      event.preventDefault();
      const ids = [...items.keys()];
      const position = ids.indexOf(item.id);
      items.delete(item.id);
      dismissed.add(item.id);
      selectedId = ids[position + 1] ?? ids[position - 1] ?? null;
      renderQueue();
    }
  } else if ((event.key === "ArrowDown" || event.key === "ArrowUp") && items.size) {
    event.preventDefault();
    const ids = [...items.values()].filter(matchesFilter).map((item) => item.id);
    const position = selectedId ? ids.indexOf(selectedId) : -1;
    const next = ids[Math.max(0, Math.min(ids.length - 1, position + (event.key === "ArrowDown" ? 1 : -1)))];
    if (next) {
      selectItem(next);
      document.querySelector<HTMLElement>(`tr[data-id="${CSS.escape(next)}"]`)?.focus();
    }
  } else if (event.key === "Escape" && selectedId) {
    selectItem(null);
  }
});

let dragDepth = 0;
const dropZone = $("drop-zone");
window.addEventListener("dragenter", (event) => { event.preventDefault(); dragDepth++; dropZone.classList.add("dragging"); });
window.addEventListener("dragover", (event) => { event.preventDefault(); });
window.addEventListener("dragleave", (event) => { event.preventDefault(); dragDepth = Math.max(0, dragDepth - 1); if (dragDepth === 0) dropZone.classList.remove("dragging"); });
window.addEventListener("drop", (event) => { event.preventDefault(); dragDepth = 0; dropZone.classList.remove("dragging"); void addFiles(filePaths(event.dataTransfer)); });

window.matchMedia("(prefers-color-scheme: dark)").addEventListener("change", () => {
  if (document.body.dataset.theme === "system") applyTheme("system");
});

loadPreferences();
loadHistory();
updateModeUi();
renderQueue();
renderHistory();
navigate("converter");

void getApi().getAppInfo().then((info) => {
  appInfo = info;
  $("sidebar-version").textContent = `v${info.version}`;
  renderAbout();
}).catch(() => {
  $("sidebar-version").textContent = "v?";
});

void getApi().ffmpegStatus().then(applyFfmpegStatus).catch((error: Error) => {
  $("ffmpeg-status").textContent = `Controle mislukt: ${error.message}`;
});
void getApi().getUpdateStatus().then(applyUpdateState).catch(() => undefined);
void getApi().whisperStatus().then(applyWhisperStatus).catch(() => undefined);

window.setInterval(() => {
  if (ffmpegState === "checking") void getApi().ffmpegStatus().then(applyFfmpegStatus).catch(() => undefined);
}, 500);

window.setTimeout(() => {
  if (ffmpegState === "checking") {
    $("ffmpeg-status").textContent = "De controle duurt te lang. Probeer opnieuw.";
  }
}, 20_000);

if (!window.videoCompressor) {
  $("ffmpeg-panel").classList.add("is-bad");
  $("sidebar-ffmpeg").dataset.state = "error";
  $("sidebar-ffmpeg").textContent = "Preload ontbreekt";
  $("ffmpeg-status").textContent = "De applicatie-API is niet geladen. Start via Electron.";
}
