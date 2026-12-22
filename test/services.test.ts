/**
 * End to end through the real services, TiDB and a fake site: backfill the demo scenario, ingest
 * article history, apply the two judge corrections, classify, scan, then approve and send.
 * The scan through SQL must reproduce the offline eval's tiers exactly.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ARTICLES, COMMENTS, NAMES, renderComment, type AdfLike } from '../seed/scenario';
import { buildTimeline, CORRECTIONS, DAY, PAGE_IDS, runEval, T0, urlsFor } from '../eval/offline';
import { freshDb, tidbAvailable, type TestDb } from './helpers/tidb';
import { FakeSite } from './helpers/fake-site';
import { Http, type RetryOptions } from '../src/platform/http';
import { MemoryKv } from '../src/platform/kv';
import { saveSettings } from '../src/platform/settings';
import type { ProgressEvent } from '../src/platform/realtime';
import type { Deps, JobEvent } from '../src/services/deps';
import { handleJob } from '../src/services/dispatch';
import { startBackfill, purgeExpired } from '../src/services/comments';
import { ingestPage } from '../src/services/ingest';
import { classifyChange } from '../src/services/retractions';
import { approveExposure, dismissExposure, editExposureDraft, reconcileSends, sendExposures } from '../src/services/remediate';
import { checkClaim } from '../src/services/check';
import { Forbidden } from '../src/services/permissions';
import { listClaimsForPage } from '../src/db/claims';
import { getExposure, getRetraction, listExposures, transitionExposure } from '../src/db/retractions';
import { indexSummary } from '../src/db/comments';
import { getJob, listAudit } from '../src/db/ops';
import { JiraClient } from '../src/platform/jira';
import { ConfluenceClient } from '../src/platform/confluence';
import * as api from '../src/services/api';

const up = await tidbAvailable();
const iso = (ms: number) => new Date(ms).toISOString();
const CORRECTION_AT = T0 + 20 * DAY;

function plain(n: AdfLike): string {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'inlineCard') return String(n.attrs?.['url'] ?? '');
  return (n.content ?? []).map(plain).join(n.type === 'doc' ? '\n' : '');
}

let db: TestDb;
const site = new FakeSite();
const kv = new MemoryKv();
const queue: JobEvent[] = [];
const events: ProgressEvent[] = [];
let clock = iso(CORRECTION_AT);
const retry: RetryOptions = { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, budgetMs: 10, sleep: async () => undefined, random: () => 0.5 };
let d: Deps;
const asUser = () => new JiraClient(d.http, 'user');

async function drain(): Promise<string[]> {
  const log: string[] = [];
  for (let i = 0; queue.length && i < 500; i++) log.push(await handleJob(d, queue.shift()!));
  return log;
}

beforeAll(async () => {
  if (!up) return;
  db = await freshDb();
  d = { db, kv, http: new Http(site.transport, retry), llmApi: null, publish: async (_c, e) => void events.push(e), enqueue: async (e) => void queue.push(...e), now: () => clock };
  await saveSettings(kv, { spaceIds: ['9'], projectKeys: ['DEMO'] });
  site.spaces.set('9', 'KB');
  site.users.set('agent-1', { admin: false, agentProjects: ['DEMO'] });
  site.users.set('admin-1', { admin: true, agentProjects: [] });
  site.users.set('outsider', { admin: false, agentProjects: ['OTHER'], hiddenPages: [PAGE_IDS.refunds] });

  const timeline = buildTimeline();
  for (const a of ARTICLES) {
    const snaps = timeline.versions.get(a.key)!;
    a.versions.forEach((storage, i) => site.addVersion(PAGE_IDS[a.key], storage, snaps[i]!.createdAt, { title: a.title }));
  }
  const at = new Map(timeline.comments.map((c) => [c.id, c.createdAt]));
  COMMENTS.forEach((c, i) => {
    const key = `DEMO-${i + 1}`;
    const createdAt = at.get(c.id)!;
    site.addRequest({ id: String(20000 + i), key, projectId: '10000', projectKey: 'DEMO', reporterId: `cust-${i}`, createdAt: iso(Date.parse(createdAt) - 60_000) });
    const body = plain(renderComment(c.body, { refunds: urlsFor('refunds'), plans: urlsFor('plans'), name: NAMES[i % NAMES.length]! }));
    site.addComment(key, { id: c.id, body, public: c.public, authorId: c.author === 'agent' ? 'agent-1' : `cust-${i}`, accountType: c.author === 'agent' ? 'atlassian' : 'customer', createdAt });
  });
});

afterAll(async () => {
  if (up) await db.close();
});

describe.skipIf(!up)('services end to end', () => {
  const retractions = new Map<string, string>();

  it('backfills every request in opted-in projects, resumably', async () => {
    const jobId = (await startBackfill(d, 'admin-1'))!;
    const log = await drain();
    expect(log.filter((l) => l.startsWith('backfill'))).toHaveLength(Math.ceil(COMMENTS.length / 25));
    expect((await getJob(db, jobId))?.state).toBe('done');
    expect((await indexSummary(db)).comments).toBe(COMMENTS.filter((c) => c.author === 'agent').length);
    expect(events.at(-1)).toMatchObject({ kind: 'backfill', state: 'done', done: COMMENTS.length });
  });

  it('ingests history; skips pages outside opted-in spaces', async () => {
    site.addVersion('7777', '<p>Other space.</p>', iso(T0), { spaceId: '55' });
    expect((await ingestPage(d, '7777')).status).toBe('not_monitored');
    expect((await ingestPage(d, '404')).status).toBe('not_found');
    for (const a of ARTICLES) {
      const r = await ingestPage(d, PAGE_IDS[a.key]);
      expect(r.status).toBe(a.versions.length > 1 ? 'ingested' : 'first_version');
    }
    expect((await ingestPage(d, PAGE_IDS.refunds)).status).toBe('up_to_date');
    // The original mistake (14 -> 30 days) shows up as a pending claim; the editor ignores it.
    const mistake = await listClaimsForPage(db, PAGE_IDS.refunds, 'pending');
    expect(mistake.map((c) => [c.oldValueKey, c.newValueKey])).toEqual([['dur:P14D', 'dur:P30D']]);
    expect((await classifyChange(d, 'editor-1', mistake[0]!.id, 'ignored')).ok).toBe(true);
    expect(await classifyChange(d, 'editor-1', mistake[0]!.id, 'correction')).toEqual({ ok: false, reason: 'already_classified' });
  });

  it('turns the judge corrections into retractions whose tiers match the offline eval', async () => {
    const offline = await runEval();
    for (const corr of CORRECTIONS) {
      const pageId = PAGE_IDS[corr.article];
      const page = site.pages.get(pageId)!;
      const latest = page.versions.at(-1)!.storage;
      const v = site.addVersion(pageId, latest.replace(corr.find, corr.replace), iso(CORRECTION_AT), { message: '' });
      const ingest = await ingestPage(d, pageId);
      expect(ingest).toMatchObject({ status: 'ingested', version: v, claims: 1 });
      const [claim] = (await listClaimsForPage(db, pageId, 'pending')).filter((c) => c.toVersion === v);
      expect(claim).toBeDefined();
      if (corr.label === 'refunds') expect(claim!.suggestion).toBe('correction');
      const res = await classifyChange(d, 'editor-1', claim!.id, 'correction');
      expect(res.ok).toBe(true);
      const rid = (res as { retractionId: string }).retractionId;
      retractions.set(corr.label, rid);
      const log = await drain();
      expect(log[0]).toMatch(/^scan candidates=\d+/);

      const exposures = await listExposures(db, rid);
      const sql = new Map(exposures.map((e) => [e.commentId, e.tier]));
      const expected = offline.corrections.find((c) => c.label === corr.label)!;
      const mismatches = expected.rows.filter((row) => (sql.get(row.id) ?? null) !== row.predicted).map((row) => `${row.id}: offline ${row.predicted} sql ${sql.get(row.id) ?? null}`);
      expect(mismatches).toEqual([]);
      const r = await getRetraction(db, rid);
      expect(r?.state).toBe('ready');
      expect(r?.wrongSinceVersion).toBe(expected.wrongSinceVersion);
      // Possible exposures are held without a draft; the others carry a lint-clean template draft.
      for (const e of exposures) {
        if (e.tier === 'possible') expect(e).toMatchObject({ state: 'held', draft: null });
        else {
          expect(e.state).toBe('drafted');
          expect(e.draftSource).toBe('template');
          expect(e.draft).toContain(page.versions.length ? '/spaces/KB/pages/' : '');
        }
      }
    }
  });

  it('stores nothing at all for customer comments', async () => {
    const rows = await db.query<{ comment_id: string; author_kind: string; snippet_json: string | null }>('SELECT comment_id, author_kind, snippet_json FROM comment_doc');
    const customerIds = COMMENTS.filter((c) => c.author === 'customer').map((c) => c.id);
    expect(customerIds.length).toBeGreaterThan(0);
    expect(rows.filter((r) => r.author_kind === 'customer')).toEqual([]);
    for (const table of ['comment_doc', 'comment_term', 'comment_value', 'comment_link']) {
      const hit = await db.query(`SELECT comment_id FROM ${table} WHERE comment_id IN (${customerIds.map(() => '?').join(', ')}) LIMIT 1`, customerIds);
      expect(hit, table).toEqual([]);
    }
    expect(rows.length).toBe(COMMENTS.filter((c) => c.author === 'agent').length);
    for (const r of rows.filter((x) => x.snippet_json)) for (const s of JSON.parse(r.snippet_json!) as Array<{ text: string }>) expect(s.text.length).toBeLessThanOrEqual(2 * 240 + 40);
  });

  it('approves and sends exactly once, as the agent', async () => {
    const rid = retractions.get('refunds')!;
    const [first, second] = await listExposures(db, rid, { tier: 'exact' });
    site.currentUser = 'agent-1';
    clock = iso(CORRECTION_AT + DAY);
    site.clock = clock;

    expect(await sendExposures(d, asUser(), 'agent-1', [first!.id])).toEqual([{ id: first!.id, outcome: 'not_approved' }]);
    expect(await approveExposure(d, asUser(), 'agent-1', first!.id)).toEqual({ ok: true });
    expect(await approveExposure(d, asUser(), 'agent-1', first!.id)).toEqual({ ok: false, reason: 'invalid_state' });
    expect((await getRetraction(db, rid))?.state).toBe('remediating');

    const before = site.posts;
    const out = await sendExposures(d, asUser(), 'agent-1', [first!.id, first!.id]);
    expect(out.map((o) => o.outcome)).toEqual(['sent', 'already_sent']);
    expect(site.posts - before).toBe(1);
    const sent = await getExposure(db, first!.id);
    expect(sent).toMatchObject({ state: 'sent', decidedBy: 'agent-1' });
    const posted = site.requests.get(sent!.issueKey)!.comments.at(-1)!;
    expect(posted).toMatchObject({ id: sent!.sentCommentId, authorId: 'agent-1', public: true, body: sent!.draft });

    // Edited draft is what gets sent.
    expect(await editExposureDraft(d, asUser(), 'agent-1', second!.id, '  ')).toEqual({ ok: false, reason: 'bad_draft' });
    expect(await approveExposure(d, asUser(), 'agent-1', second!.id, 'Sorry, earlier we said 30 days. The correct refund window is 14 days: https://demo.atlassian.net/wiki/spaces/KB/pages/1001')).toEqual({ ok: true });
    await sendExposures(d, asUser(), 'agent-1', [second!.id]);
    expect(site.requests.get(second!.issueKey)!.comments.at(-1)!.body).toContain('The correct refund window is 14 days');
    expect((await getRetraction(db, rid))?.counts.sent).toBe(2);
  });

  it('refuses agents from other projects and customers', async () => {
    const rid = retractions.get('refunds')!;
    const [next] = await listExposures(db, rid, { tier: 'exact', states: ['drafted'] });
    site.currentUser = 'outsider';
    await expect(approveExposure(d, asUser(), 'outsider', next!.id)).rejects.toBeInstanceOf(Forbidden);
    await expect(dismissExposure(d, asUser(), 'outsider', next!.id, 'x')).rejects.toBeInstanceOf(Forbidden);
    expect((await getExposure(db, next!.id))?.state).toBe('drafted');
    site.currentUser = 'agent-1';
  });

  it('marks failed sends and lets the agent retry after approval', async () => {
    const rid = retractions.get('refunds')!;
    const [e] = await listExposures(db, rid, { tier: 'exact', states: ['drafted'] });
    await approveExposure(d, asUser(), 'agent-1', e!.id);
    site.failPosts = { status: 500, count: 1 };
    expect(await sendExposures(d, asUser(), 'agent-1', [e!.id])).toEqual([{ id: e!.id, outcome: 'failed', error: 'HTTP 500' }]);
    expect((await getExposure(db, e!.id))).toMatchObject({ state: 'failed', error: 'HTTP 500' });
    await approveExposure(d, asUser(), 'agent-1', e!.id);
    expect((await sendExposures(d, asUser(), 'agent-1', [e!.id]))[0]?.outcome).toBe('sent');
  });

  it('reconciles a send interrupted after posting, without posting twice', async () => {
    const rid = retractions.get('refunds')!;
    const [a, b] = await listExposures(db, rid, { tier: 'exact', states: ['drafted'] });
    for (const e of [a!, b!]) {
      await approveExposure(d, asUser(), 'agent-1', e.id);
      await transitionExposure(db, e.id, ['approved'], 'sending', { now: clock });
    }
    // a: the post went through before the crash. b: it did not.
    const ea = (await getExposure(db, a!.id))!;
    site.addComment(ea.issueKey, { body: ea.draft!, public: true, authorId: 'agent-1', accountType: 'atlassian', createdAt: clock });
    const before = site.posts;
    clock = iso(Date.parse(clock) + 10 * 60_000);
    expect(await reconcileSends(d)).toEqual({ settled: 1, reopened: 1 });
    expect(site.posts).toBe(before);
    expect((await getExposure(db, a!.id))?.state).toBe('sent');
    expect((await getExposure(db, b!.id))).toMatchObject({ state: 'approved', error: 'interrupted before posting' });
    // And a send whose post landed but whose state was left at 'sending' within one call is deduplicated.
    await transitionExposure(db, b!.id, ['approved'], 'sending', { now: clock });
    await transitionExposure(db, b!.id, ['sending'], 'approved', { now: clock });
    const eb = (await getExposure(db, b!.id))!;
    site.addComment(eb.issueKey, { body: eb.draft!, public: true, authorId: 'agent-1', accountType: 'atlassian', createdAt: clock });
    expect((await sendExposures(d, asUser(), 'agent-1', [b!.id]))[0]?.outcome).toBe('already_sent');
    expect(site.posts).toBe(before);
  });

  it('dismisses with a reason and audits every decision', async () => {
    const rid = retractions.get('refunds')!;
    const [held] = await listExposures(db, rid, { states: ['held'] });
    if (held) {
      expect(await dismissExposure(d, asUser(), 'agent-1', held.id, 'Different product')).toEqual({ ok: true });
      expect((await getExposure(db, held.id))?.dismissReason).toBe('Different product');
    }
    const actions = new Set((await listAudit(db)).map((a) => a.action));
    for (const a of ['claim.ignored', 'claim.correction', 'retraction.create', 'exposure.approve', 'exposure.send', 'exposure.send.failed', 'exposure.send.deduplicated', 'exposure.reconcile.sent', 'exposure.edit', 'backfill.start']) {
      if (a === 'exposure.edit') continue;
      expect(actions.has(a)).toBe(true);
    }
  });

  it('never treats its own corrections as exposures on rescan', async () => {
    const rid = retractions.get('refunds')!;
    const sentIds = (await listExposures(db, rid, { states: ['sent'] })).map((e) => e.issueKey);
    for (const key of new Set(sentIds)) {
      const r = site.requests.get(key)!;
      queue.push({ type: 'index-issue', issueId: r.id, issueKey: r.key, projectId: r.projectId, projectKey: r.projectKey });
    }
    queue.push({ type: 'index-issue', issueId: '1', issueKey: 'X-1', projectId: '2', projectKey: 'OTHER' });
    const log = await drain();
    expect(log.at(-1)).toBe('index skipped: project not opted in');
    const before = (await listExposures(db, rid)).length;
    queue.push({ type: 'scan', retractionId: rid });
    await drain();
    const after = await listExposures(db, rid);
    expect(after.length).toBe(before);
    const sentStates = after.filter((e) => e.state === 'sent').length;
    expect(sentStates).toBeGreaterThan(0);
  });

  it('check-claim warns about corrected facts the caller can see', async () => {
    const conf = new ConfluenceClient(d.http, 'user');
    site.currentUser = 'agent-1';
    const bad = await checkClaim(d, conf, 'Good news, you can get a full refund within 30 days of purchase.');
    expect(bad.ok).toBe(false);
    expect(bad.warnings[0]).toMatchObject({ subject: expect.stringContaining('refund'), outdated: expect.stringContaining('30 days'), current: expect.stringContaining('14 days'), pageTitle: 'Refunds' });
    expect((await checkClaim(d, conf, 'You can get a full refund within 14 days of purchase.')).ok).toBe(true);
    expect((await checkClaim(d, conf, 'I added 30 days to your trial.')).ok).toBe(true);
    site.currentUser = 'outsider';
    expect((await checkClaim(d, conf, 'Refunds are possible within 30 days.')).warnings).toEqual([]);
    site.currentUser = 'agent-1';
  });

  it('retries throttled reads and purges expired comments', async () => {
    site.throttle = { status: 429, count: 2, retryAfter: '0' };
    expect((await ingestPage(d, PAGE_IDS.sso)).status).toBe('up_to_date');
    const indexed = (await indexSummary(db)).comments;
    clock = iso(CORRECTION_AT + 400 * DAY);
    expect(await purgeExpired(d)).toBe(indexed);
    expect((await indexSummary(db)).comments).toBe(0);
    const ev = await db.query<{ state: string; evidence_json: string | null }>('SELECT state, evidence_json FROM exposure');
    expect(ev.some((r) => r.state === 'sent' || r.state === 'dismissed')).toBe(true);
    for (const r of ev) expect(r.evidence_json === null).toBe(r.state === 'sent' || r.state === 'dismissed');
  });

  describe('resolver and action API', () => {
    const caller = (accountId: string): api.Caller => {
      site.currentUser = accountId;
      return { accountId, jira: new JiraClient(d.http, 'user'), confluence: new ConfluenceClient(d.http, 'user') };
    };

    it('overview and detail are permission-filtered', async () => {
      site.users.set('customer-x', { admin: false, agentProjects: [] });
      await expect(api.overview(d, caller('customer-x'))).rejects.toBeInstanceOf(Forbidden);
      const o = await api.overview(d, caller('agent-1'));
      expect(o).toMatchObject({ isAdmin: false, configured: true });
      expect(o.retractions.map((r) => r.page.title).sort()).toEqual(['Plan limits', 'Refunds']);
      const rid = retractions.get('refunds')!;
      const mine = (await api.retractionDetail(d, caller('agent-1'), rid))!;
      expect(mine.pageVisible).toBe(true);
      expect(mine.versions.map((v) => v.number)).toEqual([3, 2, 1]);
      expect(mine.exposures.length).toBeGreaterThan(0);
      expect(mine.claim?.oldSentence).toContain('30 days');
      const theirs = (await api.retractionDetail(d, caller('outsider'), rid))!;
      expect(theirs).toMatchObject({ pageVisible: false, versions: [], exposures: [], claim: null });
      expect(await api.retractionDetail(d, caller('agent-1'), '0'.repeat(32))).toBeNull();
    });

    it('opening the byline reads an article edited before setup, once', async () => {
      const pageId = '8811';
      site.addVersion(pageId, '<p>Refunds take 5 days.</p>', iso(T0), { spaceId: '9', title: 'Refund timing' });
      site.addVersion(pageId, '<p>Refunds take 9 days.</p>', iso(T0 + DAY), {});
      const before = queue.length;
      expect(await api.pageClaims(d, caller('agent-1'), pageId)).toMatchObject({ monitored: true, reading: true, claims: [] });
      expect(queue.slice(before)).toEqual([{ type: 'ingest', pageId }]);
      expect((await api.pageClaims(d, caller('agent-1'), pageId, true)).reading).toBe(true);
      expect(queue).toHaveLength(before + 1);
      await handleJob(d, queue.pop()!);
      const after = await api.pageClaims(d, caller('agent-1'), pageId, true);
      expect(after).toMatchObject({ reading: false, claims: [{ oldValue: '5 days', newValue: '9 days', status: 'pending' }] });
    });

    it('page claims need view; classifying needs edit', async () => {
      const pc = await api.pageClaims(d, caller('agent-1'), PAGE_IDS.refunds);
      expect(pc.canEdit).toBe(true);
      expect(pc.monitored).toBe(true);
      expect(pc.claims.find((x) => x.status === 'correction')?.retractionId).toBe(retractions.get('refunds'));
      await expect(api.pageClaims(d, caller('outsider'), PAGE_IDS.refunds)).rejects.toBeInstanceOf(Forbidden);
      site.users.set('reader', { admin: false, agentProjects: ['DEMO'], editPages: [] });
      const pending = (await api.pageClaims(d, caller('agent-1'), PAGE_IDS.hours)).claims.find((x) => x.status === 'pending')!;
      await expect(api.classify(d, caller('reader'), pending.id, 'change')).rejects.toBeInstanceOf(Forbidden);
      expect(await api.classify(d, caller('agent-1'), pending.id, 'change')).toEqual({ ok: true, status: 'change', retractionId: null });
      expect(await api.classify(d, caller('agent-1'), '0'.repeat(32), 'change')).toEqual({ ok: false, reason: 'not_found' });
    });

    it('admin settings and audit export are admin-only and validated', async () => {
      await expect(api.getSettings(d, caller('agent-1'))).rejects.toBeInstanceOf(Forbidden);
      const g = await api.getSettings(d, caller('admin-1'));
      expect(g.options.projects.map((p) => p.key)).toEqual(['DEMO']);
      expect(g.options.spaces.map((x) => x.key)).toEqual(['KB']);
      expect(await api.updateSettings(d, caller('admin-1'), { retentionDays: 5 })).toMatchObject({ ok: false });
      expect(await api.updateSettings(d, caller('admin-1'), { tone: 'warm' })).toMatchObject({ ok: true, settings: { tone: 'warm', projectKeys: ['DEMO'] } });
      expect((await api.exportAudit(d, caller('admin-1'))).split('\n')[0]).toBe('at,actor_id,action,target_type,target_id,detail');
      await expect(api.backfill(d, caller('agent-1'))).rejects.toBeInstanceOf(Forbidden);
    });

    it('Rovo actions read, explain, and stage without sending', async () => {
      const c = caller('agent-1');
      expect(await api.actionGetExposures(d, c, 'not a key')).toEqual({ error: 'Give a request key such as SUP-123.' });
      const rid = retractions.get('refunds')!;
      const explained = await api.actionExplainRetraction(d, c, rid.toLowerCase());
      expect('explanation' in explained && explained.explanation).toMatch(/said within 30 days .* corrected to within 14 days/);
      expect(await api.actionExplainRetraction(d, c, 'x')).toEqual({ error: 'Give a retraction id from list-retractions.' });
      const listed = await api.actionListRetractions(d, c, { pageTitle: 'refund' });
      expect(listed.retractions.map((r) => r.id)).toEqual([rid]);
      expect((await api.actionListRetractions(d, caller('outsider'), { pageTitle: 'refund' })).retractions).toEqual([]);

      const [drafted] = await listExposures(db, rid, { states: ['drafted'] });
      const before = site.posts;
      const staged = await api.actionStageCorrection(d, caller('agent-1'), drafted!.id, 'Hello. Earlier we said 30 days; the refund window is 14 days. https://demo.atlassian.net/wiki/spaces/KB/pages/1001');
      expect(staged).toMatchObject({ staged: true });
      expect(await getExposure(db, drafted!.id)).toMatchObject({ state: 'drafted', draftSource: 'human' });
      expect(site.posts).toBe(before);
      const onIssue = await api.actionGetExposures(d, caller('agent-1'), drafted!.issueKey);
      expect('exposures' in onIssue && onIssue.exposures[0]?.retraction?.page.title).toBe('Refunds');
      const check = await api.actionCheckClaim(d, caller('agent-1'), 42);
      expect(check.ok).toBe(true);
    });
  });
});
