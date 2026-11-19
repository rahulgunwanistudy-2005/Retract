import { describe, expect, it } from 'vitest';
import { indexComment, type AuthorKind } from '../src/comment.js';
import { MemoryIndex, type StoredComment } from '../src/match.js';
import {
  DEFAULT_THRESHOLDS,
  bm25,
  normalisedBm25,
  scoreExposure,
  valueSubjectProximity,
  type ExposureFeatures,
  type RetractionTarget,
} from '../src/score.js';
import { extractValues } from '../src/values.js';

const base: ExposureFeatures = {
  links_page: false,
  link_kind: null,
  has_old_value: false,
  has_new_value: false,
  subject_score: 0,
  subject_bm25: 0,
  proximity: null,
  author_kind: 'agent',
  in_window: true,
  is_public: true,
  old_value_raw: null,
};

describe('scoreExposure', () => {
  it('Exact: public agent comment linking the page', () => {
    expect(scoreExposure({ ...base, links_page: true, link_kind: 'confluence' })).toMatchObject({ tier: 'exact', reasons: ['linked_page'] });
    expect(scoreExposure({ ...base, links_page: true, has_old_value: true }).reasons).toEqual(['linked_page', 'said_old_value']);
  });

  it('Probable: old value near the subject', () => {
    expect(scoreExposure({ ...base, has_old_value: true, subject_score: 0.5, proximity: 2 }).tier).toBe('probable');
  });

  it('Possible: subject only, or value far from subject', () => {
    expect(scoreExposure({ ...base, subject_score: 0.6 })).toMatchObject({ tier: 'possible', reasons: ['subject_only'] });
    expect(scoreExposure({ ...base, has_old_value: true, subject_score: 0.6, proximity: 40 })).toMatchObject({
      tier: 'possible',
      reasons: ['said_old_value', 'value_far_from_subject'],
    });
    expect(scoreExposure({ ...base, has_old_value: true, subject_score: 0.6, proximity: null }).tier).toBe('possible');
  });

  it('excludes the negative cases', () => {
    expect(scoreExposure({ ...base, links_page: true, in_window: false }).reasons).toEqual(['outside_window']);
    expect(scoreExposure({ ...base, links_page: true, is_public: false }).reasons).toEqual(['not_public']);
    for (const k of ['customer', 'unknown'] as AuthorKind[]) {
      expect(scoreExposure({ ...base, links_page: true, author_kind: k }).reasons).toEqual(['not_told_by_us']);
    }
    expect(scoreExposure({ ...base, links_page: true, has_new_value: true }).reasons).toEqual(['already_corrected']);
    expect(scoreExposure({ ...base, has_old_value: true, subject_score: 0.05, proximity: 1 }).reasons).toEqual(['value_weak_subject']);
    expect(scoreExposure({ ...base, subject_score: 0.1 }).reasons).toEqual(['no_evidence']);
  });

  it('counts app and automation authors as told', () => {
    expect(scoreExposure({ ...base, links_page: true, author_kind: 'app' }).tier).toBe('exact');
    expect(scoreExposure({ ...base, links_page: true, author_kind: 'automation' }).tier).toBe('exact');
  });

  it('ranks stronger evidence higher', () => {
    const a = scoreExposure({ ...base, links_page: true, has_old_value: true, subject_score: 1, proximity: 0 }).score;
    const b = scoreExposure({ ...base, links_page: true }).score;
    expect(a).toBeGreaterThan(b);
  });
});

describe('bm25', () => {
  const stats = { docCount: 100, avgDocLength: 20, df: (t: string) => (t === 'refund' ? 5 : t === 'common' ? 90 : 0) };
  it('rewards rare terms and is zero without overlap', () => {
    const tf = new Map([['refund', 1]]);
    expect(bm25([{ term: 'refund', weight: 1 }], tf, 20, stats)).toBeGreaterThan(bm25([{ term: 'common', weight: 1 }], new Map([['common', 1]]), 20, stats));
    expect(bm25([{ term: 'x', weight: 1 }], tf, 20, stats)).toBe(0);
  });
  it('normalises to [0, 1]', () => {
    const q = [{ term: 'refund', weight: 1 }];
    expect(normalisedBm25(q, new Map([['refund', 5]]), 5, stats)).toBe(1);
    expect(normalisedBm25(q, new Map([['refund', 1]]), 20, stats)).toBeCloseTo(1, 1);
    expect(normalisedBm25([], new Map(), 0, stats)).toBe(0);
    expect(normalisedBm25(q, new Map([['refund', 1]]), 20, { ...stats, avgDocLength: 0 })).toBeGreaterThan(0);
  });
});

describe('valueSubjectProximity', () => {
  const text = 'You can get a refund within 30 days, but the trial lasts 30 days too.';
  const vals = extractValues(text);
  it('measures token distance to the nearest subject term', () => {
    expect(valueSubjectProximity(text, vals, 'dur:P30D', ['refund'])).toBe(1);
    expect(valueSubjectProximity(text, vals, 'dur:P30D', ['trial'])).toBe(2);
    expect(valueSubjectProximity(text, vals, 'dur:P14D', ['refund'])).toBeNull();
    expect(valueSubjectProximity(text, vals, 'dur:P30D', ['zebra'])).toBeNull();
    expect(valueSubjectProximity(text, vals, 'dur:P30D', [])).toBeNull();
  });
  it('is zero when the subject is inside the value span', () => {
    const t = '30 refund days';
    expect(valueSubjectProximity(t, [{ key: 'k', kind: 'duration', qualifier: null, raw: t, start: 0, end: t.length }], 'k', ['refund'])).toBe(0);
  });
});

describe('MemoryIndex', () => {
  const SITE = 'https://acme.atlassian.net';
  const mk = (id: string, text: string, at: string, author: AuthorKind = 'agent', isPublic = true): StoredComment => {
    const ix = indexComment(text);
    return { commentId: id, issueKey: `SUP-${id}`, createdAt: at, authorKind: author, isPublic, text: ix.text, links: ix.links, values: ix.values, terms: ix.terms, termCount: ix.termCount };
  };
  const target: RetractionTarget = {
    page: { pageId: '1001', spaceKey: 'KB', title: 'Refunds' },
    oldValueKey: 'dur:P30D',
    newValueKey: 'dur:P14D',
    subjectTerms: [{ term: 'refund', weight: 1 }, { term: 'window', weight: 0.5 }],
    wrongSinceAt: '2026-11-01T00:00:00Z',
    correctedAt: '2026-11-20T00:00:00Z',
  };

  const index = new MemoryIndex();
  index.add(mk('1', `Refunds are available for 30 days. ${SITE}/wiki/spaces/KB/pages/1001`, '2026-11-05T00:00:00Z'));
  index.add(mk('2', 'You can get a refund within 30 days of purchase.', '2026-11-06T00:00:00Z'));
  index.add(mk('3', 'I read that refunds take 30 days?', '2026-11-06T00:00:00Z', 'customer'));
  index.add(mk('4', 'Your free trial lasts 30 days and then billing starts.', '2026-11-07T00:00:00Z'));
  index.add(mk('5', 'Refunds are available for 14 days, not 30 days.', '2026-11-08T00:00:00Z'));
  index.add(mk('6', 'I have raised your refund request with the billing team, refund processing is underway.', '2026-11-09T00:00:00Z'));
  index.add(mk('7', 'Refunds within 30 days.', '2026-10-01T00:00:00Z'));
  index.add(mk('8', 'Refund within 30 days.', '2026-11-10T00:00:00Z', 'agent', false));
  for (let i = 0; i < 30; i++) index.add(mk(`n${i}`, `Password reset link sent, ticket ${i} handled.`, '2026-11-10T00:00:00Z'));

  it('tiers the scenario correctly', () => {
    const r = index.match(target);
    const tiers = Object.fromEntries(r.exposures.map((e) => [e.commentId, e.tier]));
    expect(tiers).toEqual({ '1': 'exact', '2': 'probable', '6': 'possible' });
    const why = Object.fromEntries(r.excluded.map((e) => [e.commentId, e.reasons[0]]));
    expect(why).toMatchObject({ '4': 'value_weak_subject', '5': 'already_corrected', '8': 'not_public' });
    expect(r.candidateCount).toBe(6); // 3 is a customer (never indexed), 7 is outside the window, noise never matches
  });

  it('never stores customer-written comments', () => {
    expect(index.size).toBe(37);
    const r = index.match(target);
    expect([...r.exposures, ...r.excluded].some((e) => e.commentId === '3')).toBe(false);
  });

  it('supports removal and re-adding', () => {
    const ix = new MemoryIndex();
    ix.add(mk('a', 'refund 30 days', '2026-11-05T00:00:00Z'));
    ix.add(mk('a', 'refund 30 days again', '2026-11-05T00:00:00Z'));
    expect(ix.size).toBe(1);
    ix.remove('a');
    ix.remove('missing');
    expect(ix.size).toBe(0);
    expect(ix.stats().avgDocLength).toBe(0);
  });

  it('caps term candidates and handles open windows', () => {
    const ix = new MemoryIndex();
    for (let i = 0; i < 5; i++) ix.add(mk(`r${i}`, 'refund refund refund question', '2026-11-05T00:00:00Z'));
    expect(ix.candidates({ ...target, correctedAt: null, oldValueKey: null }, { termCap: 2 })).toHaveLength(2);
    expect(DEFAULT_THRESHOLDS.theta2).toBeGreaterThan(DEFAULT_THRESHOLDS.theta1);
  });
});
