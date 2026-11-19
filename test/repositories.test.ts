import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { extractClaims, diffBlocks, adfToBlocks, type ExposureFeatures } from '@retract/engine';
import { freshDb, tidbAvailable, type TestDb } from './helpers/tidb';
import { getPage, getSnapshot, markIngested, saveSnapshot, upsertPage, findPageByTitle, countPages, getPagesByIds } from '../src/db/pages';
import { classifyClaim, countPendingClaims, getClaim, insertClaims, listActiveCorrections, listClaimsForPage } from '../src/db/claims';
import {
  candidateIdsByLink,
  candidateIdsByTerms,
  candidateIdsByValue,
  commentsOlderThan,
  corpusStats,
  indexCommentRow,
  indexSummary,
  loadCandidates,
  rebuildStats,
  removeComment,
  type CommentIndexRow,
} from '../src/db/comments';
import {
  createRetraction,
  editDraft,
  exposureKey,
  getExposure,
  getRetraction,
  listExposures,
  listExposuresForIssue,
  listRetractions,
  refreshCounts,
  setRetractionState,
  transitionExposure,
  upsertExposures,
} from '../src/db/retractions';
import { audit, auditCsv, createJob, getJob, latestJob, listAudit, listEvalLabels, saveEvalLabel, updateJob } from '../src/db/ops';
import { chunk, fromSqlTime, toSqlTime } from '../src/db/db';

const up = await tidbAvailable();
const NOW = '2026-11-19T10:00:00.000Z';
let db: TestDb;

beforeAll(async () => {
  if (up) db = await freshDb();
});
afterAll(async () => {
  if (up) await db.close();
});

const para = (t: string) => ({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: t }] }] });

describe.skipIf(!up)('repositories against TiDB', () => {
  it('pages and snapshots', async () => {
    await upsertPage(db, { pageId: '1001', spaceId: '9', spaceKey: 'KB', title: 'Refunds', latestVersion: 2, webUrl: 'https://x/wiki/1001', updatedAt: NOW });
    await upsertPage(db, { pageId: '1001', spaceId: '9', spaceKey: 'KB', title: 'Refunds', latestVersion: 1, webUrl: null, updatedAt: NOW });
    const p = await getPage(db, '1001');
    expect(p).toMatchObject({ title: 'Refunds', latestVersion: 2, lastIngestedVersion: 0, monitored: true });
    await markIngested(db, '1001', 2);
    await markIngested(db, '1001', 1);
    expect((await getPage(db, '1001'))?.lastIngestedVersion).toBe(2);
    expect(await getPage(db, 'nope')).toBeNull();
    expect((await findPageByTitle(db, 'KB', 'Refunds'))?.pageId).toBe('1001');
    expect(await findPageByTitle(db, 'KB', 'Other')).toBeNull();
    expect(await countPages(db)).toBe(1);
    expect(await getPagesByIds(db, [])).toEqual([]);
    expect((await getPagesByIds(db, ['1001'])).length).toBe(1);

    const blocks = adfToBlocks(para('Refunds within 30 days.'));
    await saveSnapshot(db, { pageId: '1001', version: 2, authorId: 'u1', createdAt: NOW, message: 'oops', blocks });
    await saveSnapshot(db, { pageId: '1001', version: 2, authorId: 'u1', createdAt: NOW, message: null, blocks });
    const s = await getSnapshot(db, '1001', 2);
    expect(s?.blocks[0]?.text).toBe('Refunds within 30 days.');
    expect(s?.createdAt).toBe(NOW);
    expect(await getSnapshot(db, '1001', 9)).toBeNull();
  });

  it('claims: insert is idempotent per version, classification is guarded', async () => {
    const { claims } = extractClaims(diffBlocks(adfToBlocks(para('Refunds within 30 days.')), adfToBlocks(para('Refunds within 14 days.'))));
    const base = { pageId: '1001', fromVersion: 2, toVersion: 3, claim: claims[0]!, suggestion: 'correction' as const, suggestionReason: 'r', suggestionSignals: ['a', 'b'], wrongSince: { version: 2, at: NOW, authorId: 'u1', sentence: 's' }, now: NOW };
    const ids = await insertClaims(db, [base]);
    expect(ids).toHaveLength(1);
    expect(await insertClaims(db, [base])).toEqual([]);
    const c = await getClaim(db, ids[0]!);
    expect(c).toMatchObject({ oldValueKey: 'dur:P30D', newValueKey: 'dur:P14D', status: 'pending', suggestionSignals: ['a', 'b'], wrongSince: { version: 2, at: NOW } });
    expect(await countPendingClaims(db, '1001')).toBe(1);
    expect((await listClaimsForPage(db, '1001', 'pending')).length).toBe(1);
    expect((await listClaimsForPage(db, '1001')).length).toBe(1);
    expect(await classifyClaim(db, ids[0]!, 'correction', 'editor', NOW, { version: 1, at: NOW, authorId: null, sentence: 'x' })).toBe(true);
    expect(await classifyClaim(db, ids[0]!, 'change', 'editor', NOW)).toBe(false);
    expect((await getClaim(db, ids[0]!))?.wrongSince?.version).toBe(1);
    expect(await getClaim(db, '00000000000000000000000000000000')).toBeNull();

    const rid = await createRetraction(db, { claimChangeId: ids[0]!, pageId: '1001', wrongSinceVersion: 1, wrongSinceAt: NOW, correctedAt: NOW, createdBy: 'editor', now: NOW });
    expect(await createRetraction(db, { claimChangeId: ids[0]!, pageId: '1001', wrongSinceVersion: 1, wrongSinceAt: NOW, correctedAt: NOW, createdBy: 'editor', now: NOW })).toBe(rid);
    const active = await listActiveCorrections(db);
    expect(active[0]).toMatchObject({ retractionId: rid, oldValueKey: 'dur:P30D' });
    await setRetractionState(db, rid, 'closed', NOW);
    expect(await listActiveCorrections(db)).toEqual([]);
    await setRetractionState(db, rid, 'ready', NOW);
  });

  const row = (id: string, at: string, extra: Partial<CommentIndexRow> = {}): CommentIndexRow => ({
    commentId: id,
    issueId: `i${id}`,
    issueKey: `SUP-${id}`,
    projectId: '10000',
    createdAt: at,
    authorId: 'agent-1',
    authorKind: 'agent',
    isPublic: true,
    snippets: [{ text: 'You can get a refund within 30 days.', offset: 0 }],
    bodyHash: 'aaaaaaaa',
    links: [{ pageId: '1001', kind: 'confluence' }],
    values: [{ key: 'dur:P30D', kind: 'duration', raw: 'within 30 days', offset: 20 }],
    terms: new Map([['refund', 1], ['get', 1]]),
    termCount: 2,
    ...extra,
  });

  it('comment index: insert, unchanged, update, remove keep stats consistent', async () => {
    expect(await indexCommentRow(db, row('c1', '2026-11-05T00:00:00Z'), NOW)).toBe('inserted');
    expect(await indexCommentRow(db, row('c1', '2026-11-05T00:00:00Z'), NOW)).toBe('unchanged');
    expect(await indexCommentRow(db, row('c2', '2026-11-06T00:00:00Z', { links: [], terms: new Map([['trial', 2]]), termCount: 2, snippets: null }), NOW)).toBe('inserted');
    let stats = await corpusStats(db, ['refund', 'trial', 'zzz']);
    expect(stats.docCount).toBe(2);
    expect(stats.df('refund')).toBe(1);
    expect(stats.df('zzz')).toBe(0);

    expect(await indexCommentRow(db, row('c1', '2026-11-05T00:00:00Z', { bodyHash: 'bbbbbbbb', terms: new Map([['refund', 3], ['policy', 1]]), termCount: 4 }), NOW)).toBe('updated');
    stats = await corpusStats(db, ['refund', 'get', 'policy']);
    expect(stats.docCount).toBe(2);
    expect(stats.avgDocLength).toBe(3);
    expect(stats.df('get')).toBe(0);
    expect(stats.df('policy')).toBe(1);

    const w = { start: '2026-11-01T00:00:00Z', end: '2026-11-20T00:00:00Z' };
    expect(await candidateIdsByLink(db, '1001', w, 10)).toEqual(['c1']);
    expect((await candidateIdsByValue(db, 'dur:P30D', w, 10)).sort()).toEqual(['c1', 'c2']);
    expect(await candidateIdsByValue(db, 'dur:P30D', { start: '2026-11-06T00:00:00Z', end: null }, 10)).toEqual(['c2']);
    expect(await candidateIdsByTerms(db, ['refund', 'policy'], w, 10)).toEqual(['c1']);
    expect(await candidateIdsByTerms(db, [], w, 10)).toEqual([]);

    const loaded = await loadCandidates(db, ['c1', 'c2'], ['refund'], {});
    const c1 = loaded.find((c) => c.commentId === 'c1')!;
    expect(c1).toMatchObject({ issueKey: 'SUP-c1', authorKind: 'agent', isPublic: true, termCount: 4, createdAt: '2026-11-05T00:00:00.000Z' });
    expect(c1.links[0]?.pageId).toBe('1001');
    expect(c1.values.map((v) => v.key)).toEqual(['dur:P30D']);
    expect(c1.terms.get('refund')).toBe(3);
    expect(loaded.find((c) => c.commentId === 'c2')?.text).toBe('');
    expect((await loadCandidates(db, ['c1'], [], {}))[0]?.terms.size).toBe(0);

    expect(await commentsOlderThan(db, '2026-11-06T00:00:00Z', 10)).toEqual(['c1']);
    expect((await indexSummary(db)).comments).toBe(2);
    await removeComment(db, 'c2');
    stats = await corpusStats(db, ['trial']);
    expect(stats.docCount).toBe(1);
    expect(stats.df('trial')).toBe(0);
    await rebuildStats(db);
    stats = await corpusStats(db, ['refund']);
    expect(stats).toMatchObject({ docCount: 1, avgDocLength: 4 });
    expect(stats.df('refund')).toBe(1);
  });

  it('exposures: upsert never overrides human decisions; transitions are guarded', async () => {
    const [claimId] = await insertClaims(db, [
      {
        pageId: '1002', fromVersion: 1, toVersion: 2,
        claim: extractClaims(diffBlocks(adfToBlocks(para('Standard has 5 users.')), adfToBlocks(para('Standard has 10 users.')))).claims[0]!,
        suggestion: 'unsure', suggestionReason: '', suggestionSignals: [], wrongSince: null, now: NOW,
      },
    ]);
    const rid = await createRetraction(db, { claimChangeId: claimId!, pageId: '1002', wrongSinceVersion: 1, wrongSinceAt: NOW, correctedAt: NOW, createdBy: 'e', now: NOW });
    const features: ExposureFeatures = { links_page: true, link_kind: 'confluence', has_old_value: true, has_new_value: false, subject_score: 1, subject_bm25: 1, proximity: 0, author_kind: 'agent', in_window: true, is_public: true, old_value_raw: '5 users' };
    const mk = (commentId: string, tier: 'exact' | 'possible', draft: string | null) => ({ issueKey: `SUP-${commentId}`, commentId, toldAt: NOW, tier, score: 3, reasons: ['linked_page' as const], features, evidence: { snippets: [] }, draft, draftSource: draft ? ('template' as const) : null });
    await upsertExposures(db, rid, [mk('x1', 'exact', 'draft one'), mk('x2', 'possible', 'ignored')], NOW);
    let list = await listExposures(db, rid);
    expect(list.map((e) => [e.commentId, e.tier, e.state])).toEqual([['x1', 'exact', 'drafted'], ['x2', 'possible', 'held']]);
    const x1 = list[0]!;
    expect(x1.idempotencyKey).toBe(exposureKey(rid, 'x1'));
    expect(x1.idempotencyKey).toHaveLength(32);

    expect(await editDraft(db, x1.id, 'human edit', NOW)).toBe(true);
    await upsertExposures(db, rid, [mk('x1', 'exact', 'machine redraft')], NOW);
    expect((await getExposure(db, x1.id))?.draft).toBe('human edit');

    expect(await transitionExposure(db, x1.id, ['drafted'], 'approved', { by: 'lead', now: NOW })).toBe(true);
    expect(await transitionExposure(db, x1.id, ['drafted'], 'approved', { by: 'lead2', now: NOW })).toBe(false);
    await upsertExposures(db, rid, [{ ...mk('x1', 'possible', 'x'), tier: 'possible' }], NOW);
    expect((await getExposure(db, x1.id))).toMatchObject({ state: 'approved', tier: 'exact', decidedBy: 'lead' });
    expect(await editDraft(db, x1.id, 'too late', NOW)).toBe(false);
    expect(await transitionExposure(db, x1.id, ['approved'], 'sent', { now: NOW, sentCommentId: '555', error: null })).toBe(true);
    expect(await transitionExposure(db, list[1]!.id, ['held'], 'dismissed', { by: 'lead', now: NOW, dismissReason: 'not about plans' })).toBe(true);

    await refreshCounts(db, rid, 7, NOW);
    expect((await getRetraction(db, rid))?.counts).toEqual({ exact: 1, probable: 0, possible: 0, sent: 1, candidates: 7 });
    await refreshCounts(db, rid, null, NOW);
    expect((await getRetraction(db, rid))?.counts.candidates).toBe(7);
    expect((await listExposuresForIssue(db, 'SUP-x1'))[0]?.sentCommentId).toBe('555');
    expect((await listExposures(db, rid, { tier: 'exact', states: ['sent'] })).length).toBe(1);
    expect((await listRetractions(db, { state: 'scanning' })).length).toBeGreaterThan(0);
    expect(await listRetractions(db, { pageIds: [] })).toEqual([]);
    expect((await listRetractions(db, { pageIds: ['1002'], since: '2026-01-01T00:00:00Z' })).length).toBe(1);
    expect(await getRetraction(db, '00000000000000000000000000000000')).toBeNull();
    expect(await getExposure(db, '00000000000000000000000000000000')).toBeNull();
  });

  it('jobs, audit, eval labels', async () => {
    const id = await createJob(db, 'backfill', 'project:SUP', NOW);
    await updateJob(db, id, { state: 'running', cursor: { startAt: 50 }, done: 50, total: 120, error: null, now: NOW });
    expect(await getJob<{ startAt: number }>(db, id)).toMatchObject({ state: 'running', cursor: { startAt: 50 }, done: 50, total: 120 });
    expect((await latestJob(db, 'backfill', 'project:SUP'))?.id).toBe(id);
    expect((await latestJob(db, 'backfill'))?.id).toBe(id);
    expect(await latestJob(db, 'seed')).toBeNull();
    expect(await getJob(db, '00000000000000000000000000000000')).toBeNull();

    await audit(db, { at: NOW, actorId: 'lead', action: 'exposure.approve', targetType: 'exposure', targetId: 'X1', detail: { note: 'a "quoted", value' } });
    await audit(db, { at: NOW, actorId: 'lead', action: 'retraction.create', targetType: 'retraction', targetId: 'R1', detail: null });
    const events = await listAudit(db, { since: '2026-01-01T00:00:00Z' });
    expect(events).toHaveLength(2);
    expect((await listAudit(db, { targetId: 'X1' })).length).toBe(1);
    const csv = auditCsv(events);
    expect(csv.split('\n')[0]).toBe('at,actor_id,action,target_type,target_id,detail');
    expect(csv).toContain('"{""note"":""a \\""quoted\\"", value""}"');

    await saveEvalLabel(db, { commentId: '900', scenarioId: 'p1', refunds: 'probable', planUsers: null, note: 'n' });
    await saveEvalLabel(db, { commentId: '900', scenarioId: 'p1', refunds: 'exact', planUsers: null, note: 'n' });
    expect(await listEvalLabels(db)).toEqual([{ commentId: '900', scenarioId: 'p1', refunds: 'exact', planUsers: null, note: 'n' }]);
  });
});

describe('db helpers', () => {
  it('converts times and chunks', () => {
    expect(toSqlTime('2026-11-19T10:00:00.123Z')).toBe('2026-11-19 10:00:00.123');
    expect(toSqlTime(new Date('2026-11-19T10:00:00Z'))).toBe('2026-11-19 10:00:00.000');
    expect(fromSqlTime('2026-11-19 10:00:00.123')).toBe('2026-11-19T10:00:00.123Z');
    expect(fromSqlTime(new Date('2026-11-19T10:00:00Z'))).toBe('2026-11-19T10:00:00.000Z');
    expect(fromSqlTime('2026-11-19T10:00:00Z')).toBe('2026-11-19T10:00:00.000Z');
    expect(chunk([1, 2, 3], 2)).toEqual([[1, 2], [3]]);
  });
});
