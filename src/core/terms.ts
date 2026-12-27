/**
 * "Vaktermen": the user lists the jargon of a recording (Bellman, nutsfunctie, policy iteration)
 * and words in the transcript that clearly are a mis-hearing of one of them are replaced.
 *
 * This runs on the text afterwards on purpose. Passing the terms to Whisper as a prompt only
 * works with text context switched on, and context makes Whisper skip stretches of speech
 * (measured: ~250 words lost on a 102-minute lecture) and brings back repetition loops.
 */

/** About 400 terms; a list from NotebookLM or a course glossary fits. */
export const MAX_TERMS_LENGTH = 5000;

export interface TermCorrection {
  text: string;
  /** How many words or word groups were replaced. */
  replacements: number;
}

interface Term {
  /** As the user wrote it: "Bellman", "policy iteration". */
  display: string;
  /** Lowercase letters and digits only: "bellman", "policyiteration". */
  key: string;
  words: number;
  /** Proper name (capital first letter): compounds get a hyphen, "Bellman-vergelijking". */
  isName: boolean;
}

/**
 * Split the user's list on commas, semicolons or new lines; drop empties and duplicates.
 * Lists pasted from NotebookLM or a document may carry bullets, numbers or quotes: those go.
 */
export function parseTerms(raw: string | undefined | null): string[] {
  if (!raw) return [];
  const seen = new Set<string>();
  const terms: string[] = [];
  for (const part of raw.slice(0, MAX_TERMS_LENGTH).split(/[,;\n\r]+/)) {
    const term = part
      .replace(/^\s*(?:[-*•–·]+|\d+[.)]|[a-z][.)](?=\s))\s*/u, "")
      .trim()
      .replace(/^["'“”‘’`*_]+|["'“”‘’`*_.:]+$/gu, "")
      .trim()
      .replace(/\s+/g, " ");
    const key = normalize(term);
    if (key.length < 3 || seen.has(key)) continue;
    seen.add(key);
    terms.push(term);
  }
  return terms;
}

function normalize(text: string): string {
  return text.toLowerCase().normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^a-z0-9]/g, "");
}

/**
 * Edits allowed between a word and a term. Short terms must match almost exactly;
 * long, specific terms may be further off ("nudgefunctie" is 3 edits from "nutsfunctie").
 */
function allowedDistance(length: number): number {
  if (length < 5) return 0;
  if (length < 8) return 1;
  if (length < 11) return 2;
  return 3;
}

/** Optimal string alignment distance (Levenshtein plus swapped neighbours), capped for speed. */
export function editDistance(a: string, b: string, cap = 4): number {
  if (Math.abs(a.length - b.length) > cap) return cap + 1;
  let previous2: number[] = [];
  let previous = Array.from({ length: b.length + 1 }, (_, j) => j);
  for (let i = 1; i <= a.length; i++) {
    const current = [i];
    let rowMin = i;
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      let value = Math.min(previous[j] + 1, current[j - 1] + 1, previous[j - 1] + cost);
      if (i > 1 && j > 1 && a[i - 1] === b[j - 2] && a[i - 2] === b[j - 1]) value = Math.min(value, previous2[j - 2] + 1);
      current.push(value);
      rowMin = Math.min(rowMin, value);
    }
    if (rowMin > cap) return cap + 1;
    previous2 = previous;
    previous = current;
  }
  return previous[b.length];
}

function closeTo(candidate: string, term: Term): boolean {
  if (!candidate || candidate[0] !== term.key[0]) return false;
  if (candidate === term.key) return true;
  // Budget from the shorter of the two, so a short real word is not pulled to a long term.
  const distance = editDistance(candidate, term.key);
  if (distance > allowedDistance(Math.min(candidate.length, term.key.length))) return false;
  // Mis-hearings change the start or middle ("nudgefunctie" / "nutsfunctie"); a different ending
  // usually means a different real word ("deugdethici" / "deugdethiek", "utilitaire").
  return distance <= 1 ? sameEnding(candidate, term) : candidate.slice(-4) === term.key.slice(-4);
}

/**
 * One letter off is still another word when it is in the ending: "excellente" / "excellentie",
 * "verantwoordelijkhed(en)" / "verantwoordelijkheid". Letters that sound alike count as the same
 * ("polisy" / "policy", "los" / "loss"). Names have no such look-alikes, so they are not restricted.
 */
function sameEnding(candidate: string, term: Term): boolean {
  const sound = (key: string): string => key.replace(/c(?=[eiy])|z/g, "s").replace(/c|q/g, "k").replace(/y/g, "i").replace(/v/g, "f").replace(/(.)\1/g, "$1").slice(-2);
  return term.isName || sound(candidate) === sound(term.key);
}

/** Plural and other short endings that stay glued to the term: nutsfunctie+s, policy+'s. */
const INFLECTIONS = ["", "s", "es", "en", "n", "e"];

interface Token { lead: string; core: string; trail: string }

function splitToken(word: string): Token {
  const match = /^([^\p{L}\p{N}]*)(.*?)([^\p{L}\p{N}]*)$/u.exec(word);
  return { lead: match?.[1] ?? "", core: match?.[2] ?? word, trail: match?.[3] ?? "" };
}

/**
 * Names keep the user's spelling. Other terms are written as listed, with a capital only at the
 * start of a sentence: Whisper often capitalises a word it did not recognise ("Nudge-functie").
 */
function withCase(term: Term, original: string, sentenceStart: boolean): string {
  if (term.isName) return term.display;
  const startsUpper = /^\p{Lu}/u.test(original);
  return startsUpper && sentenceStart ? term.display[0].toUpperCase() + term.display.slice(1) : term.display;
}

/** Replacement for one word, or null: exact/close match, inflection, or compound with the term in front. */
function matchSingleWord(core: string, term: Term, sentenceStart: boolean): string | null {
  const key = normalize(core);
  if (key.length < 3) return null;
  // Pick the reading closest to the term; on a tie the longer ending, so "nutsfuncties" stays plural.
  let best: { distance: number; ending: string } | null = null;
  for (const ending of INFLECTIONS) {
    const endingKey = normalize(ending);
    if (endingKey && !key.endsWith(endingKey)) continue;
    const stem = key.slice(0, key.length - endingKey.length);
    if (!closeTo(stem, term)) continue;
    const distance = editDistance(stem, term.key);
    if (!best || distance < best.distance || (distance === best.distance && ending.length > best.ending.length)) best = { distance, ending };
  }
  if (best) {
    // Keep the ending as written, including an apostrophe ("policy's").
    const ending = best.ending ? (new RegExp(`['’]?${best.ending}$`, "i").exec(core)?.[0] ?? best.ending) : "";
    return withCase(term, core, sentenceStart) + ending;
  }
  // Compound: "Belmanvergelijking" -> "Bellman-vergelijking", "nutfunctiewaarde" -> "nutsfunctiewaarde".
  const rest = core.replace(/^.*?-/, "");
  if (core.includes("-")) {
    const head = core.slice(0, core.indexOf("-"));
    if (closeTo(normalize(head), term) && rest.length >= 3) return `${withCase(term, core, sentenceStart)}-${rest}`;
    return null;
  }
  // Glued compounds are riskier ("utilitaire" is not "utility" + "aire"): the second part must be
  // a real word of five or more letters and the first part may be at most one letter off.
  // For short ordinary terms it must be exact: "ondersteunen" is not "ouders" + "teunen".
  const compoundDistance = term.key.length >= 11 ? allowedDistance(term.key.length) : term.isName ? 1 : 0;
  // Already spelled right in front ("verantwoordelijkheidsladder"): only cut exactly there.
  const exactHead = key.startsWith(term.key);
  for (let cut = term.key.length - 1; cut <= term.key.length + 1; cut++) {
    if (exactHead && cut !== term.key.length) continue;
    if (cut < 4 || cut > key.length - 5) continue;
    const head = core.slice(0, cut);
    const tail = core.slice(cut);
    if (!/^\p{L}+$/u.test(tail)) continue;
    const headKey = normalize(head);
    if (headKey[0] === term.key[0] && editDistance(headKey, term.key) <= compoundDistance && sameEnding(headKey, term)) {
      return term.isName ? `${term.display}-${tail.toLowerCase()}` : `${withCase(term, core, sentenceStart)}${tail}`;
    }
  }
  return null;
}

export function applyTerms(text: string, rawTerms: string[] | string | undefined | null): TermCorrection {
  const list = Array.isArray(rawTerms) ? rawTerms : parseTerms(rawTerms);
  const terms: Term[] = list
    .map((display) => ({ display, key: normalize(display), words: display.split(" ").length, isName: /^\p{Lu}/u.test(display) }))
    .filter((term) => term.key.length >= 3)
    // Longest first, so "policy iteration" wins over "policy".
    .sort((a, b) => b.key.length - a.key.length);
  if (!terms.length) return { text, replacements: 0 };
  // Words that already are a term are never rewritten into another term.
  const exact = new Set(terms.map((term) => term.key));
  // Every match needs the same first letter (closeTo), so only those terms are tried per word.
  // This keeps long lists fast; the order within a letter stays longest first.
  const byLetter = new Map<string, Term[]>();
  for (const term of terms) {
    const bucket = byLetter.get(term.key[0]) ?? [];
    bucket.push(term);
    byLetter.set(term.key[0], bucket);
  }
  let replacements = 0;
  // Lines are pieces of running speech, cut anywhere: match over the whole text, so a term split
  // over two lines ("nut" / "functie") is found too. It then goes to the line it starts on.
  const lines = text.split("\n").map((): string[] => []);
  const words: string[] = [];
  const lineOf: number[] = [];
  text.split("\n").forEach((line, index) => {
    for (const word of line.split(" ")) if (word) { words.push(word); lineOf.push(index); }
  });
  const out: string[] = [];
  let i = 0;
  while (i < words.length) {
    let done = false;
    // A word without letters of its own ("—") may still start a joined group: then try all.
    const first = normalize(splitToken(words[i]).core)[0];
    const candidates = first === undefined ? terms : byLetter.get(first) ?? [];
    for (const term of candidates) {
      // A spoken term can come out as more or fewer words: "nut functie", "policyiteration".
      // One word first: joining with the next word is only for terms Whisper split up.
      const spans = term.words > 1 ? [term.words, term.words + 1, term.words - 1] : [1, 2];
      for (const span of spans) {
        if (span < 1 || i + span > words.length) continue;
        const group = words.slice(i, i + span).map(splitToken);
        // Never join across a sentence end.
        if (group.slice(0, -1).some((token) => /[.!?:;,]/.test(token.trail))) continue;
        // Extra words are only glued on when each is a real part ("nut functie"), never "de" or "het".
        if (span > term.words && group.some((token) => normalize(token.core).length < 3)) continue;
        // The term itself is in there with a word too many ("met" + "morele onzekerheid"): keep that word.
        if (span > term.words && [group.slice(1), group.slice(0, -1)].some((part) => closeTo(normalize(part.map((token) => token.core).join("")), term))) continue;
        const core = group.map((token) => token.core).join("");
        const lead = group[0].lead;
        const previous = out.length ? out[out.length - 1] : "";
        const sentenceStart = previous === "" || /[.!?]["')]*$/.test(previous);
        const trail = group[group.length - 1].trail;
        let replacement: string | null = null;
        if (span === 1) {
          if (exact.has(normalize(core)) && normalize(core) !== term.key) continue;
          replacement = matchSingleWord(core, term, sentenceStart);
        } else if (closeTo(normalize(core), term)) {
          replacement = withCase(term, group[0].core, sentenceStart);
        }
        if (replacement === null) continue;
        const original = words.slice(i, i + span).join(" ");
        const updated = `${lead}${replacement}${trail}`;
        if (updated !== original) replacements++;
        out.push(updated);
        lines[lineOf[i]].push(updated);
        i += span;
        done = true;
        break;
      }
      if (done) break;
    }
    if (!done) {
      out.push(words[i]);
      lines[lineOf[i]].push(words[i]);
      i++;
    }
  }
  return { text: lines.map((line) => line.join(" ")).join("\n"), replacements };
}
