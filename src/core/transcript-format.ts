import { applyTerms } from "./terms";

/** One piece of recognised speech, times in milliseconds from the start of the recording. */
export interface Segment {
  from: number;
  to: number;
  text: string;
}

/** Reads whisper-cli's `-oj` output. Throws when the file is not what whisper writes. */
export function parseWhisperJson(raw: string): Segment[] {
  let data: { transcription?: unknown };
  try {
    data = JSON.parse(raw.replace(/^\uFEFF/, "")) as { transcription?: unknown };
  } catch {
    throw new Error("Whisper gaf een onleesbaar resultaat terug.");
  }
  if (!data || !Array.isArray(data.transcription)) throw new Error("Whisper gaf een onverwacht resultaat terug.");
  const segments: Segment[] = [];
  for (const entry of data.transcription as Array<{ offsets?: { from?: unknown; to?: unknown }; text?: unknown }>) {
    const from = Number(entry?.offsets?.from);
    const to = Number(entry?.offsets?.to);
    const text = typeof entry?.text === "string" ? entry.text.replace(/\s+/g, " ").trim() : "";
    if (!text || !Number.isFinite(from) || !Number.isFinite(to)) continue;
    segments.push({ from: Math.max(0, from), to: Math.max(from, to), text });
  }
  return segments;
}

interface Token { text: string; segment: number }

/**
 * Removes Whisper repetition loops and corrects technical terms, per segment so the times stay
 * right. Loops often run across segments, so they are collapsed over the whole text; a segment
 * left empty is dropped.
 */
export function cleanSegments(segments: Segment[], terms?: string): { segments: Segment[]; termCorrections: number } {
  const tokens: Token[] = segments.flatMap((segment, index) =>
    segment.text.split(/\s+/).filter(Boolean).map((text) => ({ text, segment: index })));
  const words = new Map<number, string[]>();
  for (const token of collapseTokens(tokens)) {
    const list = words.get(token.segment) ?? [];
    list.push(token.text);
    words.set(token.segment, list);
  }
  const kept = segments.flatMap((segment, index) => {
    const list = words.get(index);
    return list ? [{ ...segment, text: list.join(" ") }] : [];
  });
  // applyTerms keeps the number of lines, so one line per segment maps back one-to-one. A line can
  // become empty when its only word joined a term on the line before; that segment is dropped.
  const { text, replacements } = applyTerms(kept.map((segment) => segment.text).join("\n"), terms);
  const lines = text.split("\n");
  if (lines.length !== kept.length) return { segments: kept, termCorrections: 0 };
  const sentences = capitalizeSentences(lines);
  return { segments: kept.map((segment, index) => ({ ...segment, text: sentences[index] })).filter((segment) => segment.text), termCorrections: replacements };
}

/** Dutch, English, French, German and Spanish abbreviations that do not end a sentence. */
const ABBREVIATIONS = new Set([
  "bv", "bijv", "bvb", "nl", "resp", "ca", "enz", "etc", "nr", "blz", "pag", "art", "fig", "vgl", "cf", "incl", "excl",
  "prof", "dr", "ir", "ing", "mr", "mevr", "mrs", "ms", "dhr", "st", "vs", "max", "min", "evt", "zgn", "zog", "al", "bzw", "usw", "sr", "sra"
]);

/**
 * Whisper sometimes starts a sentence in lower case after a full stop ("activiteit. leren").
 * Only a plain lower-case word right after a clear sentence end changes; abbreviations, "3.",
 * "...", "'s avonds" and spellings such as "iPhone" stay. Sentences may run on in the next line.
 */
export function capitalizeSentences(lines: string[]): string[] {
  let previous = "";
  return lines.map((line) => line.split(" ").map((word) => {
    const upper = endsSentence(previous) && /^\p{Ll}[\p{Ll}\p{M}'’-]*[^\p{L}\p{N}]*$/u.test(word);
    if (word) previous = word;
    return upper ? word[0].toUpperCase() + word.slice(1) : word;
  }).join(" "));
}

function endsSentence(word: string): boolean {
  const match = /^(.*?)([.!?]+)["'”’)]*$/u.exec(word);
  if (!match || match[2].includes("..")) return false;
  if (/[!?]/.test(match[2])) return true;
  const core = match[1].replace(/^[^\p{L}\p{N}]+/u, "").toLowerCase();
  // One letter ("p."), dots inside ("o.a.") and numbers ("3.") are not sentence ends.
  return core.length > 1 && !core.includes(".") && !/^\d+$/.test(core) && !ABBREVIATIONS.has(core);
}

/** Plain text, one line per segment: loops removed, blank lines dropped (input: whisper's `-otxt`). */
export function cleanTranscript(raw: string): string {
  const lines = raw.replace(/^\uFEFF/, "").split(/\r?\n/).map((line) => line.trim()).filter(Boolean);
  return cleanSegments(lines.map((text) => ({ from: 0, to: 0, text }))).segments.map((segment) => segment.text).join("\n");
}

/**
 * Safety net for Whisper repetition loops ("dat in ons dat in ons dat in ons ..."):
 * a phrase repeated three or more times back to back is kept once. Two repeats stay,
 * because people do repeat a phrase for emphasis.
 */
export function collapseRepeats(text: string): string {
  return collapseTokens(text.split(/\s+/).filter(Boolean).map((word) => ({ text: word, segment: 0 })))
    .map((token) => token.text)
    .join(" ");
}

const MAX_PHRASE_WORDS = 40;

function collapseTokens(tokens: Token[]): Token[] {
  const keys = tokens.map((token) => token.text.toLowerCase().replace(/[.,;:!?"'()]/g, ""));
  const same = (a: number, b: number, n: number): boolean => {
    for (let k = 0; k < n; k++) if (keys[a + k] !== keys[b + k]) return false;
    return true;
  };
  const out: Token[] = [];
  let i = 0;
  while (i < tokens.length) {
    let collapsed = false;
    for (let n = 1; n <= MAX_PHRASE_WORDS && i + n * 3 <= tokens.length; n++) {
      if (keys.slice(i, i + n).join("") === "") continue;
      let repeats = 1;
      while (i + (repeats + 1) * n <= tokens.length && same(i, i + repeats * n, n)) repeats++;
      // Single words need more repeats ("ja ja ja" is normal speech); phrases loop from three.
      if (repeats >= (n === 1 ? 4 : 3)) {
        // First copy for the capital letter, last word of the last copy for the closing punctuation;
        // that word stays with the first copy so it is not shown at the time of the last one.
        const last = i + repeats * n - 1;
        out.push(...tokens.slice(i, i + n - 1), { text: tokens[last].text, segment: tokens[i + n - 1].segment });
        i += repeats * n;
        collapsed = true;
        break;
      }
    }
    if (!collapsed) out.push(tokens[i++]);
  }
  return out;
}

/** `[12:34]`, or `[1:02:03]` past the hour. */
export function formatStamp(ms: number): string {
  const total = Math.floor(Math.max(0, ms) / 1000);
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = String(total % 60).padStart(2, "0");
  return hours > 0 ? `[${hours}:${String(minutes).padStart(2, "0")}:${seconds}]` : `[${String(minutes).padStart(2, "0")}:${seconds}]`;
}

const PARAGRAPH_MIN_WORDS = 70;
const PARAGRAPH_MAX_WORDS = 160;

/**
 * Readable text: paragraphs of a few sentences, each starting with the time it was said.
 * Whisper's pieces follow on without pauses (silence is skipped), so paragraphs end at a
 * sentence end once long enough, or at a segment boundary when nobody stops talking.
 */
export function formatParagraphs(segments: Segment[]): string {
  const paragraphs: string[] = [];
  let current: string[] = [];
  let start = 0;
  let words = 0;
  for (const segment of segments) {
    if (!current.length) start = segment.from;
    current.push(segment.text);
    words += segment.text.split(/\s+/).length;
    const sentenceEnd = /[.!?…]["'”’)]*$/.test(segment.text);
    if ((sentenceEnd && words >= PARAGRAPH_MIN_WORDS) || words >= PARAGRAPH_MAX_WORDS) {
      paragraphs.push(`${formatStamp(start)} ${current.join(" ")}`);
      current = [];
      words = 0;
    }
  }
  if (current.length) paragraphs.push(`${formatStamp(start)} ${current.join(" ")}`);
  return paragraphs.join("\n\n");
}

function srtTime(ms: number): string {
  const value = Math.max(0, Math.round(ms));
  const pad = (n: number, width = 2): string => String(n).padStart(width, "0");
  return `${pad(Math.floor(value / 3_600_000))}:${pad(Math.floor(value / 60_000) % 60)}:${pad(Math.floor(value / 1000) % 60)},${pad(value % 1000, 3)}`;
}

const SUBTITLE_LINE = 42;
const MIN_CUE_MS = 1000;

/** Two balanced lines when a segment is too long for one; one line otherwise. */
export function wrapSubtitle(text: string): string {
  if (text.length <= SUBTITLE_LINE) return text;
  const words = text.split(" ");
  let best = text;
  let bestScore = Infinity;
  for (let i = 1; i < words.length; i++) {
    const first = words.slice(0, i).join(" ");
    const second = words.slice(i).join(" ");
    // Shortest longest line first (it has to fit on screen), then the most even split.
    const score = Math.max(first.length, second.length) * 1000 + Math.abs(first.length - second.length);
    if (score < bestScore) {
      bestScore = score;
      best = `${first}\n${second}`;
    }
  }
  return best;
}

/** SubRip subtitles, one cue per segment, never overlapping and on screen at least a second. */
export function formatSrt(segments: Segment[]): string {
  return segments.map((segment, index) => {
    const next = segments[index + 1]?.from ?? Infinity;
    const end = Math.min(Math.max(segment.to, segment.from + MIN_CUE_MS), Math.max(next, segment.from + 1));
    return `${index + 1}\n${srtTime(segment.from)} --> ${srtTime(end)}\n${wrapSubtitle(segment.text)}\n`;
  }).join("\n");
}
