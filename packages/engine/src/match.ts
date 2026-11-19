/**
 * Candidate generation and tiering over an in-memory index. The backend implements the same
 * three lookups in Forge SQL (comment_link, comment_value, comment_term); this module is the
 * reference implementation used by tests, the offline eval and the bench.
 *
 * Candidates come only from indexed lookups, never from scanning every comment:
 *   1. comments linking the page inside the window,
 *   2. comments containing the old value key inside the window,
 *   3. comments containing a primary subject term inside the window (feeds the Possible tier).
 */
import { linkTargetsPage } from './links.js';
import {
  DEFAULT_THRESHOLDS,
  computeFeatures,
  isToldByUs,
  scoreExposure,
  type CandidateComment,
  type CorpusStats,
  type ExposureFeatures,
  type ReasonCode,
  type RetractionTarget,
  type Thresholds,
  type Tier,
} from './score.js';

export interface StoredComment extends CandidateComment {
  commentId: string;
  issueKey: string;
}

export interface Exposure {
  commentId: string;
  issueKey: string;
  tier: Tier;
  score: number;
  reasons: ReasonCode[];
  features: ExposureFeatures;
}

export interface Excluded {
  commentId: string;
  issueKey: string;
  reasons: ReasonCode[];
  features: ExposureFeatures;
}

export interface MatchResult {
  exposures: Exposure[];
  excluded: Excluded[];
  candidateCount: number;
}

export interface MatchOptions {
  thresholds?: Thresholds;
  cap?: number;
  termCap?: number;
}

export class MemoryIndex {
  private readonly docs = new Map<string, StoredComment>();
  private readonly df = new Map<string, number>();
  private totalLength = 0;

  add(c: StoredComment): void {
    if (this.docs.has(c.commentId)) this.remove(c.commentId);
    if (!isToldByUs(c.authorKind)) return;
    this.docs.set(c.commentId, c);
    for (const t of c.terms.keys()) this.df.set(t, (this.df.get(t) ?? 0) + 1);
    this.totalLength += c.termCount;
  }

  remove(commentId: string): void {
    const c = this.docs.get(commentId);
    if (!c) return;
    this.docs.delete(commentId);
    for (const t of c.terms.keys()) this.df.set(t, (this.df.get(t) ?? 1) - 1);
    this.totalLength -= c.termCount;
  }

  get size(): number {
    return this.docs.size;
  }

  stats(): CorpusStats {
    const n = this.docs.size;
    return { docCount: n, avgDocLength: n ? this.totalLength / n : 0, df: (t) => this.df.get(t) ?? 0 };
  }

  candidates(r: RetractionTarget, options: MatchOptions = {}): StoredComment[] {
    const cap = options.cap ?? 2000;
    const termCap = options.termCap ?? 500;
    const start = Date.parse(r.wrongSinceAt);
    const end = r.correctedAt ? Date.parse(r.correctedAt) : Infinity;
    const inWindow = (c: StoredComment): boolean => {
      const t = Date.parse(c.createdAt);
      return t >= start && t < end;
    };
    const out = new Map<string, StoredComment>();
    const docs = [...this.docs.values()].filter(inWindow).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    for (const c of docs) if (c.links.some((l) => linkTargetsPage(l, r.page))) out.set(c.commentId, c);
    if (r.oldValueKey) for (const c of docs) if (c.values.some((v) => v.key === r.oldValueKey)) out.set(c.commentId, c);
    const primary = r.subjectTerms.filter((t) => t.weight >= 1).map((t) => t.term);
    let added = 0;
    for (const c of docs) {
      if (added >= termCap) break;
      if (!out.has(c.commentId) && primary.some((t) => c.terms.has(t))) {
        out.set(c.commentId, c);
        added++;
      }
    }
    return [...out.values()].slice(0, cap);
  }

  match(r: RetractionTarget, options: MatchOptions = {}): MatchResult {
    const thresholds = options.thresholds ?? DEFAULT_THRESHOLDS;
    const stats = this.stats();
    const cands = this.candidates(r, options);
    const exposures: Exposure[] = [];
    const excluded: Excluded[] = [];
    for (const c of cands) {
      const features = computeFeatures(c, r, stats);
      const res = scoreExposure(features, thresholds);
      if (res.tier) exposures.push({ commentId: c.commentId, issueKey: c.issueKey, tier: res.tier, score: res.score, reasons: res.reasons, features });
      else excluded.push({ commentId: c.commentId, issueKey: c.issueKey, reasons: res.reasons, features });
    }
    const order: Record<Tier, number> = { exact: 0, probable: 1, possible: 2 };
    exposures.sort((a, b) => order[a.tier] - order[b.tier] || b.score - a.score);
    return { exposures, excluded, candidateCount: cands.length };
  }
}
