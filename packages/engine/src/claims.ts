/**
 * Rule-first claim extraction. A changed sentence pair yields a claim when:
 *  - a value key of some kind differs (14 days -> 30 days, Standard -> Premium), or
 *  - the same value gains or loses a qualifier (30 days -> up to 30 days), or
 *  - negation flips with no value change ("Add-ons are refundable" -> "Add-ons are not refundable").
 *
 * Pairs that changed meaningfully but match none of the rules are returned as `llmCandidates`;
 * the LLM step (llm.ts) may turn them into claims. Nothing here needs the LLM.
 */
import type { Block } from './adf.js';
import type { SentenceChange } from './diff.js';
import { STOPWORDS, contentTerms, stem, tokenize } from './text.js';
import { extractValues, fullKey, type ValueKind, type ValueOptions, type ValueToken } from './values.js';

export type ClaimKind = ValueKind | 'qualifier' | 'negation' | 'statement';

export interface ExtractedClaim {
  kind: ClaimKind;
  oldSentence: string;
  newSentence: string | null;
  blockPath: string;
  context: string[];
  /** Short human phrase, e.g. "refund window (Annual)". */
  subject: string;
  /** Weighted stems used for BM25 subject scoring. Primary terms weigh 1, context terms 0.5. */
  subjectTerms: Array<{ term: string; weight: number }>;
  /** Attribute label, e.g. "Refund window" or "duration". */
  attribute: string;
  oldValue: ValueToken | null;
  newValue: ValueToken | null;
  extractor: 'rule' | 'llm' | 'rule+llm';
  confidence: number;
}

export interface ExtractionResult {
  claims: ExtractedClaim[];
  /** Modified pairs with real wording changes that no rule explained. */
  llmCandidates: SentenceChange[];
}

const NEGATIONS = new Set([
  'not', 'no', 'never', 'cannot', "can't", "isn't", "aren't", "doesn't", "don't", "won't", "wasn't", 'unavailable',
  'excluded', 'non-refundable', 'nonrefundable', 'ineligible', 'unsupported', 'none', 'neither', 'nor',
]);

const KIND_ATTRIBUTE: Record<ValueKind, string> = {
  duration: 'duration', money: 'price', percent: 'percentage', quantity: 'limit', size: 'size', date: 'date',
  time: 'time', days: 'days', version: 'version', tier: 'plan', url: 'link', email: 'email address', phone: 'phone number',
};

export function negationCount(sentence: string): number {
  return tokenize(sentence).filter((t) => NEGATIONS.has(t.lower) || t.lower.endsWith("n't")).length;
}

export function extractClaims(changes: readonly SentenceChange[], options: ValueOptions = {}): ExtractionResult {
  const claims: ExtractedClaim[] = [];
  const llmCandidates: SentenceChange[] = [];
  for (const ch of changes) {
    if (ch.kind === 'inserted') continue; // nothing old was said, so nothing to retract
    const oldS = ch.oldSentence!;
    const block = ch.oldBlock!;
    const oldVals = extractValues(oldS, options);
    if (ch.kind === 'deleted') {
      for (const v of oldVals) claims.push(makeClaim(v.kind, oldS, null, block, ch.newBlock, v, null, 0.4));
      continue;
    }
    const newS = ch.newSentence!;
    const newVals = extractValues(newS, options);
    const found = valueClaims(oldS, newS, block, ch.newBlock, oldVals, newVals);
    if (found.length) {
      claims.push(...found);
      continue;
    }
    if (negationCount(oldS) % 2 !== negationCount(newS) % 2) {
      claims.push(makeClaim('negation', oldS, newS, block, ch.newBlock, null, null, 0.7));
      continue;
    }
    if (meaningfulWordingChange(stripValues(oldS, oldVals), stripValues(newS, newVals))) llmCandidates.push(ch);
  }
  return { claims, llmCandidates };
}

function valueClaims(
  oldS: string,
  newS: string,
  oldBlock: Block,
  newBlock: Block | null,
  oldVals: ValueToken[],
  newVals: ValueToken[],
): ExtractedClaim[] {
  const out: ExtractedClaim[] = [];
  const kinds = new Set<ValueKind>([...oldVals, ...newVals].map((v) => v.kind));
  for (const kind of kinds) {
    const o = oldVals.filter((v) => v.kind === kind);
    const n = newVals.filter((v) => v.kind === kind);
    const removed = multisetMinus(o, n, (v) => v.key);
    const added = multisetMinus(n, o, (v) => v.key);
    const pairs = Math.min(removed.length, added.length);
    for (let i = 0; i < pairs; i++) {
      const confidence = removed.length === 1 && added.length === 1 ? 0.95 : 0.7;
      out.push(makeClaim(kind, oldS, newS, oldBlock, newBlock, removed[i]!, added[i]!, confidence));
    }
    for (let i = pairs; i < removed.length; i++) out.push(makeClaim(kind, oldS, newS, oldBlock, newBlock, removed[i]!, null, 0.5));
    if (removed.length === 0 && added.length === 0) {
      // Same base keys: a qualifier may have changed.
      const qo = multisetMinus(o, n, fullKey);
      const qn = multisetMinus(n, o, fullKey);
      for (let i = 0; i < Math.min(qo.length, qn.length); i++) {
        out.push(makeClaim('qualifier', oldS, newS, oldBlock, newBlock, qo[i]!, qn[i]!, 0.8));
      }
    }
  }
  return out;
}

function multisetMinus<T>(a: readonly T[], b: readonly T[], key: (x: T) => string): T[] {
  const counts = new Map<string, number>();
  for (const x of b) counts.set(key(x), (counts.get(key(x)) ?? 0) + 1);
  const out: T[] = [];
  for (const x of a) {
    const c = counts.get(key(x)) ?? 0;
    if (c > 0) counts.set(key(x), c - 1);
    else out.push(x);
  }
  return out;
}

function stripValues(s: string, vals: readonly ValueToken[]): string {
  let out = s;
  for (const v of [...vals].sort((a, b) => b.start - a.start)) out = out.slice(0, v.start) + ' ' + out.slice(v.end);
  return out;
}

function meaningfulWordingChange(a: string, b: string): boolean {
  const ta = new Set(contentTerms(a));
  const tb = new Set(contentTerms(b));
  let diff = 0;
  for (const t of ta) if (!tb.has(t)) diff++;
  for (const t of tb) if (!ta.has(t)) diff++;
  return diff > 0;
}

function makeClaim(
  kind: ClaimKind,
  oldS: string,
  newS: string | null,
  oldBlock: Block,
  newBlock: Block | null,
  oldValue: ValueToken | null,
  newValue: ValueToken | null,
  confidence: number,
): ExtractedClaim {
  const subj = subjectFor(oldS, oldValue, oldBlock);
  return {
    kind,
    oldSentence: oldS,
    newSentence: newS,
    blockPath: (newBlock ?? oldBlock).path,
    context: oldBlock.context,
    subject: subj.subject,
    subjectTerms: subj.terms,
    attribute: subj.attribute ?? (oldValue ? KIND_ATTRIBUTE[oldValue.kind] : kind === 'negation' ? 'availability' : 'statement'),
    oldValue,
    newValue,
    extractor: 'rule',
    confidence: subj.subject ? confidence : confidence * 0.6,
  };
}

interface Subject {
  subject: string;
  attribute: string | null;
  terms: Array<{ term: string; weight: number }>;
}

/**
 * The subject is the nearest run of content words to the value (left first, then right), plus
 * the table header and row label when the value sits in a table, plus the nearest heading.
 */
export function subjectFor(sentence: string, value: ValueToken | null, block: Block): Subject {
  const weights = new Map<string, number>();
  const add = (text: string, w: number): void => {
    for (const t of contentTerms(text)) weights.set(t, Math.max(weights.get(t) ?? 0, w));
  };
  const heading = block.context[block.context.length - 1] ?? '';

  if (block.cells && value) {
    const cell = block.cells.find((c) => c.text.length > 0 && value.raw.length > 0 && c.text.includes(value.raw.trim()));
    const label = block.cells[0]?.text ?? '';
    if (cell?.header) {
      // "Users: 5" -- the header is the value's own unit, so the row label ("Standard") is what
      // distinguishes this claim from any other "5 users".
      const unit = value.kind === 'quantity' ? value.key.split(':')[1] ?? '' : '';
      const headerIsUnit = unit !== '' && contentTerms(cell.header).includes(stem(unit));
      const hasLabel = label !== '' && label !== cell.text;
      add(cell.header, headerIsUnit && hasLabel ? 0.5 : 1);
      if (hasLabel) add(label, headerIsUnit ? 1 : 0.5);
      add(heading, 0.5);
      const subject = (label && label !== cell.text ? `${cell.header} (${label})` : cell.header).toLowerCase();
      return { subject, attribute: cell.header, terms: toTerms(weights) };
    }
  }

  const toks = tokenize(sentence);
  let phrase: string[] = [];
  if (value) {
    const before = withoutRangeStart(toks.filter((t) => t.end <= value.start)).reverse();
    const after = toks.filter((t) => t.start >= value.end);
    phrase = nearestRun(before).reverse();
    if (phrase.length === 0) phrase = nearestRun(after);
  } else {
    phrase = toks.filter((t) => t.kind === 'word' && !STOPWORDS.has(t.lower) && !NEGATIONS.has(t.lower)).slice(0, 4).map((t) => t.text);
  }
  // Head noun (last word of the run) is the subject; earlier words are modifiers ("full refund").
  // Negation claims have no value anchor, so every picked word counts fully.
  if (value && phrase.length > 1) {
    add(phrase.slice(0, -1).join(' '), 0.5);
    add(phrase[phrase.length - 1]!, 1);
  } else add(phrase.join(' '), 1);
  add(heading, 0.5);
  if (weights.size === 0) add(sentence, 0.5);
  return { subject: phrase.join(' ').toLowerCase(), attribute: null, terms: toTerms(weights) };
}

/** For the end of a range ("9am-5pm"), look past its start, so both ends share one subject. */
function withoutRangeStart(before: ReturnType<typeof tokenize>): ReturnType<typeof tokenize> {
  const joiner = before[before.length - 1];
  if (!joiner || !/^(-|\u2013|\u2014|to|until|through)$/.test(joiner.lower)) return before;
  let i = before.length - 2;
  if (i >= 0 && /^(am|pm)$/.test(before[i]!.lower)) i--;
  return i >= 0 && /^[$\u20ac\u00a3]?\d/.test(before[i]!.text) ? before.slice(0, i) : before;
}

/** Time zones follow a time but never say what the time is about. */
const ZONES = new Set(['et', 'est', 'edt', 'ct', 'cst', 'cdt', 'mt', 'mst', 'mdt', 'pt', 'pst', 'pdt', 'utc', 'gmt', 'bst', 'cet', 'cest', 'ist', 'aest', 'aedt', 'jst']);

/** Predicate words that sit between a subject and its value ("SSO is available on Standard"). */
const GLUE = new Set([
  'available', 'included', 'offered', 'supported', 'enabled', 'provided', 'allowed', 'valid', 'eligible', 'required',
  'limited', 'applies', 'apply', 'take', 'takes', 'taking', 'get', 'gets', 'receive', 'receives', 'last', 'lasts',
  'costs', 'cost', 'priced', 'set', 'capped', 'open', 'opens', 'close', 'closes', 'runs', 'run', 'usually', 'typically',
  'currently', 'now', 'only', 'starts', 'start', 'ends', 'end', 'processed', 'issued', 'paid', 'kept', 'retained', 'stored',
]);

/**
 * First contiguous run of content words. Before the run starts, up to four stopwords, glue
 * words or label colons may be skipped; once the run has started, any non-content token ends it.
 */
function nearestRun(toks: ReturnType<typeof tokenize>): string[] {
  const run: string[] = [];
  let skipped = 0;
  for (const t of toks) {
    const word = t.kind === 'word' && t.lower.length > 1;
    const content = word && !STOPWORDS.has(t.lower) && !NEGATIONS.has(t.lower) && !GLUE.has(t.lower) && !ZONES.has(t.lower);
    if (content) {
      run.push(t.text);
      if (run.length >= 4) break;
    } else if (run.length > 0) break;
    else if (t.kind === 'symbol' && t.text !== '-' && t.text !== ':') break;
    else if (t.kind === 'number') break;
    else if (++skipped > 4) break;
  }
  return run;
}

function toTerms(weights: Map<string, number>): Array<{ term: string; weight: number }> {
  return [...weights.entries()].map(([term, weight]) => ({ term, weight })).sort((a, b) => b.weight - a.weight || a.term.localeCompare(b.term));
}

