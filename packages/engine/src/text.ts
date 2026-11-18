/**
 * Text utilities shared by every stage: hashing, sentence splitting, tokenisation,
 * a light stemmer and similarity measures. Deterministic and dependency-free.
 */

/** FNV-1a 32-bit, hex. Stable across runtimes; used for block and sentence identity. */
export function hash(text: string): string {
  let h = 0x811c9dc5;
  for (let i = 0; i < text.length; i++) {
    h ^= text.charCodeAt(i);
    h = Math.imul(h, 0x01000193);
  }
  return (h >>> 0).toString(16).padStart(8, '0');
}

/** Collapse whitespace and normalise typographic punctuation. */
export function normaliseWhitespace(text: string): string {
  return text
    .replace(/[‘’‛]/g, "'")
    .replace(/[“”‟]/g, '"')
    .replace(/[–—−]/g, '-')
    .replace(/ /g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
}

const ABBREVIATIONS = new Set([
  'e.g', 'i.e', 'etc', 'vs', 'approx', 'incl', 'excl', 'no', 'mr', 'mrs', 'ms', 'dr', 'st',
  'jan', 'feb', 'mar', 'apr', 'jun', 'jul', 'aug', 'sep', 'sept', 'oct', 'nov', 'dec', 'inc', 'ltd',
]);

/**
 * Split text into sentences. Handles decimals ("99.9%"), versions ("v2.3.1"), common
 * abbreviations, URLs and the pipe-separated table rows produced by the ADF normaliser
 * (a table row is always one sentence).
 */
export function splitSentences(text: string): string[] {
  const t = normaliseWhitespace(text);
  if (!t) return [];
  const out: string[] = [];
  let start = 0;
  for (let i = 0; i < t.length; i++) {
    const ch = t[i];
    if (ch !== '.' && ch !== '!' && ch !== '?' && ch !== ';') continue;
    const next = t[i + 1];
    if (next !== undefined && next !== ' ') continue; // "2.3", "example.com", "e.g."
    if (ch === '.') {
      const wordMatch = /([A-Za-z.]+)$/.exec(t.slice(start, i));
      const word = wordMatch?.[1]?.toLowerCase().replace(/\.$/, '');
      if (word && ABBREVIATIONS.has(word)) continue;
      if (word && word.length === 1 && /[A-Z]/.test(wordMatch?.[1] ?? '')) continue; // initials
    }
    const after = t.slice(i + 2, i + 3);
    if (ch !== ';' && after && !/[A-Z0-9"'(\[]/.test(after)) continue;
    const s = t.slice(start, i + 1).trim();
    if (s) out.push(s);
    start = i + 1;
  }
  const tail = t.slice(start).trim();
  if (tail) out.push(tail);
  return out;
}

export interface Token {
  text: string;
  lower: string;
  start: number;
  end: number;
  kind: 'word' | 'number' | 'symbol';
}

/** Tokenise into words, numbers (with internal . , : and /), and single symbols. Offsets into the input. */
export function tokenize(text: string): Token[] {
  const re = /(\d[\d,]*(?:\.\d+)?(?::\d{2})?)|([A-Za-z][A-Za-z'\-]*[A-Za-z]|[A-Za-z])|(\S)/g;
  const out: Token[] = [];
  for (let m = re.exec(text); m; m = re.exec(text)) {
    const raw = m[0];
    const kind = m[1] ? 'number' : m[2] ? 'word' : 'symbol';
    out.push({ text: raw, lower: raw.toLowerCase(), start: m.index, end: m.index + raw.length, kind });
  }
  return out;
}

export const STOPWORDS = new Set(
  (
    'a an the and or but if then else of to in on at by for with from into onto over under about ' +
    'as is are was were be been being am do does did done have has had having can could will would ' +
    'shall should may might must this that these those it its it\'s they them their there here we us ' +
    'our you your yours i me my he she his her him not no nor so too very just only also than such ' +
    'any all each every some most more less few many much other another same own both either neither ' +
    'what which who whom whose when where why how up down out off again further once per via within ' +
    'without between during before after above below until while because through upon onto' +
    ' please thanks thank hi hello dear regards let know'
  ).split(/\s+/),
);

/**
 * Minimal suffix-stripping stemmer (a small subset of Porter step 1 and 2), enough to
 * collapse "refunds"/"refunded"/"refunding" and "policies"/"policy". Deterministic so
 * comment_term rows and query terms agree.
 */
export function stem(word: string): string {
  let w = word.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith("'s")) w = w.slice(0, -2);
  if (w.endsWith('ies') && w.length > 4) w = w.slice(0, -3) + 'y';
  else if (w.endsWith('sses')) w = w.slice(0, -2);
  else if (w.endsWith('ss') || w.endsWith('us') || w.endsWith('is')) {
    /* keep */
  } else if (w.endsWith('s') && w.length > 3) w = w.slice(0, -1);
  if (w.endsWith('ing') && w.length > 5) w = undouble(w.slice(0, -3));
  else if (w.endsWith('ed') && w.length > 4) w = undouble(w.slice(0, -2));
  if (w.endsWith('ation') && w.length > 7) w = w.slice(0, -5) + 'e';
  return w;
}

function undouble(w: string): string {
  const n = w.length;
  if (n >= 2 && w[n - 1] === w[n - 2] && !/[lsz]/.test(w[n - 1] ?? '')) return w.slice(0, -1);
  return w;
}

/** Content terms (stemmed, stopwords and numbers removed) in order of appearance. */
export function contentTerms(text: string): string[] {
  const out: string[] = [];
  for (const t of tokenize(text)) {
    if (t.kind !== 'word') continue;
    if (STOPWORDS.has(t.lower)) continue;
    if (t.lower.length < 2) continue;
    out.push(stem(t.lower));
  }
  return out;
}

/** Term frequency map of content terms. */
export function termFrequencies(text: string): Map<string, number> {
  const tf = new Map<string, number>();
  for (const term of contentTerms(text)) tf.set(term, (tf.get(term) ?? 0) + 1);
  return tf;
}

/** Dice coefficient over lowercased word/number tokens. 1 = identical bags. */
export function similarity(a: string, b: string): number {
  const ta = tokenize(a).filter((t) => t.kind !== 'symbol').map((t) => t.lower);
  const tb = tokenize(b).filter((t) => t.kind !== 'symbol').map((t) => t.lower);
  if (ta.length === 0 && tb.length === 0) return 1;
  if (ta.length === 0 || tb.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const t of ta) counts.set(t, (counts.get(t) ?? 0) + 1);
  let common = 0;
  for (const t of tb) {
    const c = counts.get(t) ?? 0;
    if (c > 0) {
      common++;
      counts.set(t, c - 1);
    }
  }
  return (2 * common) / (ta.length + tb.length);
}

/** Generic longest-common-subsequence alignment returning matched index pairs. */
export function lcsPairs<T>(a: readonly T[], b: readonly T[], eq: (x: T, y: T) => boolean): Array<[number, number]> {
  const n = a.length;
  const m = b.length;
  const dp: number[][] = Array.from({ length: n + 1 }, () => new Array<number>(m + 1).fill(0));
  for (let i = n - 1; i >= 0; i--) {
    const row = dp[i]!;
    const below = dp[i + 1]!;
    for (let j = m - 1; j >= 0; j--) {
      row[j] = eq(a[i]!, b[j]!) ? below[j + 1]! + 1 : Math.max(below[j]!, row[j + 1]!);
    }
  }
  const pairs: Array<[number, number]> = [];
  let i = 0;
  let j = 0;
  while (i < n && j < m) {
    if (eq(a[i]!, b[j]!)) {
      pairs.push([i, j]);
      i++;
      j++;
    } else if (dp[i + 1]![j]! >= dp[i]![j + 1]!) i++;
    else j++;
  }
  return pairs;
}

/** Cut a window of +-radius characters around [start, end), snapped to word boundaries. */
export function snippetWindow(text: string, start: number, end: number, radius = 240): { text: string; offset: number } {
  let s = Math.max(0, start - radius);
  let e = Math.min(text.length, end + radius);
  if (s > 0) {
    const sp = text.indexOf(' ', s);
    if (sp !== -1 && sp < start) s = sp + 1;
  }
  if (e < text.length) {
    const sp = text.lastIndexOf(' ', e);
    if (sp > end) e = sp;
  }
  return { text: text.slice(s, e), offset: s };
}
