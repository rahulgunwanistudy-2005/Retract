/**
 * Exposure scoring. A pure function over a stored feature vector so the backend, the eval
 * script and the bench all tier identically (docs/DECISIONS.md D5).
 */
import type { AuthorKind } from './comment.js';
import type { LinkKind, ParsedLink } from './links.js';
import { linkTargetsPage } from './links.js';
import { tokenize, stem } from './text.js';
import type { ValueToken } from './values.js';

export type Tier = 'exact' | 'probable' | 'possible';

export interface ExposureFeatures {
  links_page: boolean;
  link_kind: LinkKind | null;
  has_old_value: boolean;
  has_new_value: boolean;
  /**
   * Weighted share of the claim's subject terms present in the comment, in [0, 1]. Tiering uses
   * this (docs/DECISIONS.md D6).
   */
  subject_score: number;
  /** BM25 of the subject over this comment, normalised against an ideal match. Ranking and evidence only. */
  subject_bm25: number;
  /** Token distance between the old value and the nearest subject term, or null. */
  proximity: number | null;
  author_kind: AuthorKind;
  in_window: boolean;
  is_public: boolean;
  /** Raw text of the old value as written in the comment, for evidence rendering. */
  old_value_raw: string | null;
}

export interface Thresholds {
  /** Subject score needed for Probable. */
  theta1: number;
  /** Subject score needed for Possible. */
  theta2: number;
  /** Max token distance between value and subject for Probable. */
  k: number;
}

/** Tuned on the eval set by eval/tune.ts; see docs/DECISIONS.md. */
export const DEFAULT_THRESHOLDS: Thresholds = { theta1: 0.4, theta2: 0.5, k: 8 };

export type ReasonCode =
  | 'linked_page'
  | 'said_old_value'
  | 'near_subject'
  | 'subject_only'
  | 'value_far_from_subject'
  | 'value_weak_subject'
  | 'not_public'
  | 'not_told_by_us'
  | 'outside_window'
  | 'already_corrected'
  | 'no_evidence';

export interface ScoreResult {
  tier: Tier | null;
  score: number;
  reasons: ReasonCode[];
}

const TOLD: ReadonlySet<AuthorKind> = new Set<AuthorKind>(['agent', 'app', 'automation']);

/**
 * Whether a comment can tell a customer something on the organisation's behalf. Only these are
 * indexed: customer-written text is never stored, not even as terms or values.
 */
export function isToldByUs(kind: AuthorKind): boolean {
  return TOLD.has(kind);
}

export function scoreExposure(f: ExposureFeatures, t: Thresholds = DEFAULT_THRESHOLDS): ScoreResult {
  const score = rankScore(f);
  if (!f.in_window) return { tier: null, score, reasons: ['outside_window'] };
  if (!f.is_public) return { tier: null, score, reasons: ['not_public'] };
  if (!TOLD.has(f.author_kind)) return { tier: null, score, reasons: ['not_told_by_us'] };
  if (f.has_new_value) return { tier: null, score, reasons: ['already_corrected'] };

  if (f.links_page) {
    const reasons: ReasonCode[] = ['linked_page'];
    if (f.has_old_value) reasons.push('said_old_value');
    return { tier: 'exact', score, reasons };
  }
  if (f.has_old_value) {
    const near = f.proximity !== null && f.proximity <= t.k;
    if (f.subject_score >= t.theta1 && near) return { tier: 'probable', score, reasons: ['said_old_value', 'near_subject'] };
    if (f.subject_score >= t.theta2) {
      return { tier: 'possible', score, reasons: ['said_old_value', near ? 'value_weak_subject' : 'value_far_from_subject'] };
    }
    return { tier: null, score, reasons: ['value_weak_subject'] };
  }
  if (f.subject_score >= t.theta2) return { tier: 'possible', score, reasons: ['subject_only'] };
  return { tier: null, score, reasons: ['no_evidence'] };
}

/** Ordering score within a tier (higher first). Not used for tiering. */
function rankScore(f: ExposureFeatures): number {
  let s = 0;
  if (f.links_page) s += 3;
  if (f.has_old_value) s += 2;
  s += f.subject_score + f.subject_bm25;
  if (f.proximity !== null) s += 1 / (1 + f.proximity);
  if (f.has_new_value) s -= 4;
  return Number(s.toFixed(4));
}

// ---------------------------------------------------------------------------------------------
// BM25 over comment_term / term_stat.

export interface CorpusStats {
  docCount: number;
  avgDocLength: number;
  df: (term: string) => number;
}

export interface WeightedTerm {
  term: string;
  weight: number;
}

const K1 = 1.2;
const B = 0.75;

function idf(stats: CorpusStats, term: string): number {
  const df = Math.max(0, stats.df(term));
  return Math.log(1 + (stats.docCount - df + 0.5) / (df + 0.5));
}

export function bm25(query: readonly WeightedTerm[], tf: ReadonlyMap<string, number>, docLength: number, stats: CorpusStats): number {
  const avg = stats.avgDocLength || 1;
  let s = 0;
  for (const { term, weight } of query) {
    const f = tf.get(term) ?? 0;
    if (f === 0) continue;
    s += weight * idf(stats, term) * ((f * (K1 + 1)) / (f + K1 * (1 - B + (B * docLength) / avg)));
  }
  return s;
}

/** BM25 divided by the score of an ideal average-length document containing every query term once. */
export function normalisedBm25(query: readonly WeightedTerm[], tf: ReadonlyMap<string, number>, docLength: number, stats: CorpusStats): number {
  let ideal = 0;
  for (const { term, weight } of query) ideal += weight * idf(stats, term);
  if (ideal <= 0) return 0;
  return Math.min(1, bm25(query, tf, docLength, stats) / ideal);
}

/** Weighted share of query terms that occur in the document. */
export function subjectCoverage(query: readonly WeightedTerm[], tf: ReadonlyMap<string, number>): number {
  let total = 0;
  let hit = 0;
  for (const { term, weight } of query) {
    total += weight;
    if ((tf.get(term) ?? 0) > 0) hit += weight;
  }
  return total > 0 ? hit / total : 0;
}

// ---------------------------------------------------------------------------------------------

/** Minimum token distance between any occurrence of the value and any subject term. */
export function valueSubjectProximity(text: string, values: readonly ValueToken[], valueKey: string, subjectTerms: readonly string[]): number | null {
  const occ = values.filter((v) => v.key === valueKey);
  if (occ.length === 0 || subjectTerms.length === 0) return null;
  const toks = tokenize(text);
  const want = new Set(subjectTerms);
  const subjIdx: number[] = [];
  toks.forEach((t, i) => {
    if (t.kind === 'word' && want.has(stem(t.lower))) subjIdx.push(i);
  });
  if (subjIdx.length === 0) return null;
  let best = Infinity;
  for (const v of occ) {
    const vi = toks.map((t, i) => ({ t, i })).filter(({ t }) => t.start >= v.start && t.end <= v.end).map(({ i }) => i);
    if (vi.length === 0) continue;
    const lo = Math.min(...vi);
    const hi = Math.max(...vi);
    for (const s of subjIdx) {
      if (s >= lo && s <= hi) return 0;
      best = Math.min(best, s < lo ? lo - s : s - hi);
    }
  }
  return Number.isFinite(best) ? best : null;
}

export interface CandidateComment {
  createdAt: string;
  authorKind: AuthorKind;
  isPublic: boolean;
  text: string;
  links: readonly ParsedLink[];
  values: readonly ValueToken[];
  terms: ReadonlyMap<string, number>;
  termCount: number;
}

export interface RetractionTarget {
  page: { pageId: string; spaceKey?: string | null; title?: string | null };
  oldValueKey: string | null;
  newValueKey: string | null;
  subjectTerms: readonly WeightedTerm[];
  /** ISO timestamps. The window is [wrongSinceAt, correctedAt). */
  wrongSinceAt: string;
  correctedAt: string | null;
}

export function computeFeatures(c: CandidateComment, r: RetractionTarget, stats: CorpusStats): ExposureFeatures {
  const link = c.links.find((l) => linkTargetsPage(l, r.page)) ?? null;
  const old = r.oldValueKey ? c.values.find((v) => v.key === r.oldValueKey) ?? null : null;
  const t = Date.parse(c.createdAt);
  const inWindow = t >= Date.parse(r.wrongSinceAt) && (r.correctedAt === null || t < Date.parse(r.correctedAt));
  return {
    links_page: link !== null,
    link_kind: link?.kind ?? null,
    has_old_value: old !== null,
    has_new_value: r.newValueKey !== null && c.values.some((v) => v.key === r.newValueKey),
    subject_score: Number(subjectCoverage(r.subjectTerms, c.terms).toFixed(4)),
    subject_bm25: Number(normalisedBm25(r.subjectTerms, c.terms, c.termCount, stats).toFixed(4)),
    proximity: r.oldValueKey ? valueSubjectProximity(c.text, c.values, r.oldValueKey, r.subjectTerms.map((s) => s.term)) : null,
    author_kind: c.authorKind,
    in_window: inWindow,
    is_public: c.isPublic,
    old_value_raw: old?.raw ?? null,
  };
}
