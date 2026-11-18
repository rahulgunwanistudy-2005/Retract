/**
 * Block-level then sentence-level diff between two page versions.
 *
 * 1. LCS on block hashes gives anchors that did not change.
 * 2. Inside each gap between anchors, old and new blocks are paired by text similarity
 *    (order-preserving); unpaired blocks are whole insertions or deletions.
 * 3. Inside each paired block, sentences are aligned the same way: LCS on exact text, then
 *    similarity pairing in the gaps. Sentence pairs that share a value kind pair at a lower bar,
 *    because "Refunds take 30 days" -> "You have two weeks to get a refund" is the case we care about.
 * 4. A token diff over each modified pair drives highlighting in the UI.
 */
import type { Block } from './adf.js';
import { contentTerms, lcsPairs, similarity, splitSentences, tokenize } from './text.js';
import { extractValues, type ValueOptions } from './values.js';

export interface SentenceChange {
  kind: 'modified' | 'inserted' | 'deleted';
  oldSentence: string | null;
  newSentence: string | null;
  oldBlock: Block | null;
  newBlock: Block | null;
  similarity: number;
}

export interface DiffOptions {
  blockThreshold?: number;
  sentenceThreshold?: number;
  /** Lower bar for sentence pairs that share a value kind. */
  valuePairThreshold?: number;
  values?: ValueOptions;
}

export function diffBlocks(oldBlocks: readonly Block[], newBlocks: readonly Block[], options: DiffOptions = {}): SentenceChange[] {
  const blockThreshold = options.blockThreshold ?? 0.3;
  const out: SentenceChange[] = [];
  const anchors = lcsPairs(oldBlocks, newBlocks, (a, b) => a.hash === b.hash);
  let oi = 0;
  let ni = 0;
  for (const [ao, an] of [...anchors, [oldBlocks.length, newBlocks.length] as [number, number]]) {
    const oldGap = oldBlocks.slice(oi, ao);
    const newGap = newBlocks.slice(ni, an);
    const pairs = pairInOrder(oldGap, newGap, (a, b) => blockScore(a, b), blockThreshold);
    const usedOld = new Set(pairs.map(([i]) => i));
    const usedNew = new Set(pairs.map(([, j]) => j));
    oldGap.forEach((b, i) => {
      if (!usedOld.has(i)) out.push(...wholeBlock(b, 'deleted'));
    });
    for (const [i, j] of pairs) out.push(...diffSentences(oldGap[i]!, newGap[j]!, options));
    newGap.forEach((b, j) => {
      if (!usedNew.has(j)) out.push(...wholeBlock(b, 'inserted'));
    });
    oi = ao + 1;
    ni = an + 1;
  }
  return out;
}

function blockScore(a: Block, b: Block): number {
  if (a.type !== b.type && !(a.type === 'paragraph' && b.type === 'listItem') && !(a.type === 'listItem' && b.type === 'paragraph')) return 0;
  const s = Math.max(similarity(a.text, b.text), sharedSentenceRatio(a.text, b.text));
  // Same table row label is strong evidence the row was edited, not replaced.
  const la = a.cells?.[0]?.text;
  const lb = b.cells?.[0]?.text;
  if (la && lb && la === lb) return Math.max(s, 0.9);
  return s;
}

/** Dice over stemmed content terms: "Refunds take 30 days" vs "get a refund" share "refund". */
export function termSimilarity(a: string, b: string): number {
  const ta = new Set(contentTerms(a));
  const tb = new Set(contentTerms(b));
  if (ta.size === 0 || tb.size === 0) return 0;
  let common = 0;
  for (const t of ta) if (tb.has(t)) common++;
  return (2 * common) / (ta.size + tb.size);
}

function sharedSentenceRatio(a: string, b: string): number {
  const sa = splitSentences(a);
  const sb = new Set(splitSentences(b));
  if (sa.length < 2) return 0;
  return sa.filter((s) => sb.has(s)).length / Math.max(sa.length, sb.size);
}

function wholeBlock(b: Block, kind: 'inserted' | 'deleted'): SentenceChange[] {
  return splitSentences(b.text).map((s) => ({
    kind,
    oldSentence: kind === 'deleted' ? s : null,
    newSentence: kind === 'inserted' ? s : null,
    oldBlock: kind === 'deleted' ? b : null,
    newBlock: kind === 'inserted' ? b : null,
    similarity: 0,
  }));
}

function valueKinds(s: string, opts: ValueOptions | undefined): Set<string> {
  return new Set(extractValues(s, opts).map((v) => v.kind));
}

function diffSentences(a: Block, b: Block, options: DiffOptions): SentenceChange[] {
  const threshold = options.sentenceThreshold ?? 0.35;
  const valueThreshold = options.valuePairThreshold ?? 0.15;
  const sa = splitSentences(a.text);
  const sb = splitSentences(b.text);
  const out: SentenceChange[] = [];
  const anchors = lcsPairs(sa, sb, (x, y) => x === y);
  let oi = 0;
  let ni = 0;
  for (const [ao, an] of [...anchors, [sa.length, sb.length] as [number, number]]) {
    const og = sa.slice(oi, ao);
    const ng = sb.slice(ni, an);
    const pairs = pairInOrder(
      og,
      ng,
      (x, y) => {
        const sim = Math.max(similarity(x, y), termSimilarity(x, y));
        if (sim >= threshold) return sim;
        const kx = valueKinds(x, options.values);
        for (const k of valueKinds(y, options.values)) if (kx.has(k)) return sim >= valueThreshold ? threshold : sim;
        return sim;
      },
      threshold,
    );
    const usedOld = new Set(pairs.map(([i]) => i));
    const usedNew = new Set(pairs.map(([, j]) => j));
    og.forEach((s, i) => {
      if (!usedOld.has(i)) out.push({ kind: 'deleted', oldSentence: s, newSentence: null, oldBlock: a, newBlock: null, similarity: 0 });
    });
    for (const [i, j] of pairs) {
      out.push({ kind: 'modified', oldSentence: og[i]!, newSentence: ng[j]!, oldBlock: a, newBlock: b, similarity: similarity(og[i]!, ng[j]!) });
    }
    ng.forEach((s, j) => {
      if (!usedNew.has(j)) out.push({ kind: 'inserted', oldSentence: null, newSentence: s, oldBlock: null, newBlock: b, similarity: 0 });
    });
    oi = ao + 1;
    ni = an + 1;
  }
  return out;
}

/**
 * Order-preserving greedy pairing: repeatedly take the highest-scoring pair that does not cross
 * an existing pair. O(n^2 m^2) worst case but gaps are small (a handful of blocks per edit).
 */
export function pairInOrder<T>(a: readonly T[], b: readonly T[], score: (x: T, y: T) => number, threshold: number): Array<[number, number]> {
  const cands: Array<[number, number, number]> = [];
  for (let i = 0; i < a.length; i++) for (let j = 0; j < b.length; j++) {
    const s = score(a[i]!, b[j]!);
    if (s >= threshold) cands.push([s, i, j]);
  }
  cands.sort((x, y) => y[0] - x[0] || x[1] - y[1] || x[2] - y[2]);
  const pairs: Array<[number, number]> = [];
  for (const [, i, j] of cands) {
    if (pairs.some(([pi, pj]) => pi === i || pj === j || (pi < i) !== (pj < j))) continue;
    pairs.push([i, j]);
  }
  return pairs.sort((x, y) => x[0] - y[0]);
}

export interface TokenOp {
  op: 'eq' | 'del' | 'ins';
  text: string;
}

/** Word-level diff used for highlighting. Whitespace between tokens is preserved on the side it came from. */
export function tokenDiff(a: string, b: string): TokenOp[] {
  const ta = tokenize(a);
  const tb = tokenize(b);
  const pairs = lcsPairs(ta, tb, (x, y) => x.lower === y.lower);
  const ops: TokenOp[] = [];
  const pushOp = (op: TokenOp['op'], text: string): void => {
    const last = ops[ops.length - 1];
    if (last && last.op === op) last.text += text;
    else ops.push({ op, text });
  };
  const piece = (src: string, toks: typeof ta, k: number): string => {
    const t = toks[k]!;
    const next = toks[k + 1];
    return src.slice(t.start, next ? next.start : src.length);
  };
  let i = 0;
  let j = 0;
  for (const [pi, pj] of [...pairs, [ta.length, tb.length] as [number, number]]) {
    while (i < pi) pushOp('del', piece(a, ta, i++));
    while (j < pj) pushOp('ins', piece(b, tb, j++));
    if (pi < ta.length) {
      pushOp('eq', piece(b, tb, pj));
      i++;
      j++;
    }
  }
  return ops;
}
