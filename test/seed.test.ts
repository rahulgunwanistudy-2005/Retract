/**
 * The live seeder against the simulated site: it must post the scenario in timeline order, keep
 * customer words out of comments, resume without duplicating, and produce data on which the real
 * pipeline reproduces the offline eval's tiers. This is what makes the judge demo trustworthy.
 */
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ARTICLES, COMMENTS, CUSTOMERS } from '../seed/scenario';
import { emptyState, NEW_PROJECT, NEW_SPACE, seedSite, type SeedConfig, type SeedState } from '../seed/live';
import { CORRECTIONS, DAY, runEval, T0 } from '../eval/offline';
import { freshDb, tidbAvailable, type TestDb } from './helpers/tidb';
import { FakeSite } from './helpers/fake-site';
import { Http, type RetryOptions } from '../src/platform/http';
import { MemoryKv } from '../src/platform/kv';
import { saveSettings } from '../src/platform/settings';
import type { Deps, JobEvent } from '../src/services/deps';
import { handleJob } from '../src/services/dispatch';
import { startBackfill } from '../src/services/comments';
import { ingestPage } from '../src/services/ingest';
import { classifyChange } from '../src/services/retractions';
import { listClaimsForPage } from '../src/db/claims';
import { listExposures } from '../src/db/retractions';

const up = await tidbAvailable();
const retry: RetryOptions = { maxAttempts: 3, baseDelayMs: 1, maxDelayMs: 2, budgetMs: 10, sleep: async () => undefined, random: () => 0.5 };
const cfg: SeedConfig = { site: 'https://demo.atlassian.net', customerEmail: (n) => `customer-${n}@example.com` };

describe.skipIf(!up)('live seeder', () => {
  const site = new FakeSite();
  const http = new Http(site.transport, retry);
  const hooks = { save: () => undefined, log: () => undefined, pause: async () => void (site.clock = new Date(Date.parse(site.clock) + 3_600_000).toISOString()) };
  let state: SeedState;
  let db: TestDb;

  beforeAll(async () => {
    site.clock = new Date(T0).toISOString();
    site.autoAdvance = 60_000;
    site.users.set('agent-1', { admin: true, agentProjects: [NEW_PROJECT.key] });
    state = await seedSite(http, cfg, emptyState(), hooks);
    db = await freshDb();
  });
  afterAll(async () => db?.close());

  it('creates its own space, project and customers, and picks a request type it can fill in', () => {
    expect([...site.spaces.values()]).toEqual([NEW_SPACE.key]);
    expect(site.projects.map((p) => p.key)).toEqual([NEW_PROJECT.key]);
    expect(state.desk).toMatchObject({ requestTypeId: '21', projectKey: NEW_PROJECT.key });
    expect([...site.customers.values()]).toEqual(CUSTOMERS.map((name) => ({ name, onDesk: true })));
  });

  it('posts every article, request and agent reply once, in timeline order', async () => {
    expect(Object.keys(state.pages).sort()).toEqual(ARTICLES.map((a) => a.key).sort());
    for (const a of ARTICLES) expect(site.pages.get(state.pages[a.key]!.id)!.versions).toHaveLength(a.versions.length);
    expect(site.requests.size).toBe(COMMENTS.length);
    const posted = [...site.requests.values()].flatMap((r) => r.comments);
    expect(posted).toHaveLength(COMMENTS.filter((c) => c.author === 'agent').length);
    // Every reply from the wrong window is newer than the Refunds mistake; every earlier one is older.
    const mistakeAt = site.pages.get(state.pages.refunds!.id)!.versions[1]!.createdAt;
    for (const c of COMMENTS.filter((x) => x.author === 'agent')) {
      const at = site.requests.get(state.requests[c.id]!)!.comments[0]!.createdAt;
      expect(c.phase === 'wrong' ? at > mistakeAt : at < mistakeAt, c.id).toBe(true);
    }
  });

  it('keeps customer words in the request, never in a comment by the agent', () => {
    for (const c of COMMENTS.filter((x) => x.author === 'customer')) {
      const r = site.requests.get(state.requests[c.id]!)!;
      expect(r.comments).toEqual([]);
      expect(r.reporterId).toMatch(/^customer:/);
    }
  });

  it('resumes without creating anything twice', async () => {
    const before = { pages: site.pages.size, requests: site.requests.size, posts: site.posts };
    await seedSite(http, cfg, state, hooks);
    expect({ pages: site.pages.size, requests: site.requests.size, posts: site.posts }).toEqual(before);
  });

  it('produces data on which the pipeline reproduces the offline eval', async () => {
    const kv = new MemoryKv();
    const queue: JobEvent[] = [];
    const d: Deps = { db, kv, http, llmApi: null, publish: async () => undefined, enqueue: async (e) => void queue.push(...e), now: () => site.clock };
    const drain = async () => {
      for (let i = 0; queue.length && i < 500; i++) await handleJob(d, queue.shift()!);
    };
    await saveSettings(kv, { spaceIds: [state.spaceId!], projectKeys: [NEW_PROJECT.key] });
    await startBackfill(d, 'admin');
    await drain();
    for (const a of ARTICLES) await ingestPage(d, state.pages[a.key]!.id);

    const offline = await runEval();
    const scenarioOf = new Map(Object.entries(state.requests).map(([id, key]) => [key, id]));
    site.clock = new Date(T0 + 20 * DAY).toISOString();
    for (const corr of CORRECTIONS) {
      // What the person running the demo does: edit the article in Confluence.
      const p = state.pages[corr.article]!;
      const page = site.pages.get(p.id)!;
      const next = page.versions.length + 1;
      await http.json('confluence', 'user', `/wiki/api/v2/pages/${p.id}`, { method: 'PUT', body: { id: p.id, status: 'current', title: page.title, body: { representation: 'storage', value: page.versions.at(-1)!.storage.replace(corr.find, corr.replace) }, version: { number: next, message: '' } } });
      await ingestPage(d, p.id);
      const [claim] = (await listClaimsForPage(db, p.id, 'pending')).filter((c) => c.toVersion === next);
      expect(claim, corr.label).toBeDefined();
      const res = await classifyChange(d, 'editor-1', claim!.id, 'correction');
      expect(res.ok).toBe(true);
      await drain();
      const sql = new Map((await listExposures(db, (res as { retractionId: string }).retractionId)).map((e) => [scenarioOf.get(e.issueKey), e.tier]));
      const expected = offline.corrections.find((c) => c.label === corr.label)!;
      const mismatches = expected.rows.filter((row) => (sql.get(row.id) ?? null) !== row.predicted).map((row) => `${row.id}: offline ${row.predicted} seeded ${sql.get(row.id) ?? null}`);
      expect(mismatches, corr.label).toEqual([]);
    }
  });
});
