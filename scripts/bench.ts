/**
 * Scale benchmark against a real TiDB (the engine behind Forge SQL).
 *
 *   docker run -d --name retract-tidb -p 4000:4000 pingcap/tidb:v8.5.1
 *   npm run bench                 # 20,000 comments
 *   npm run bench -- --comments 50000
 *
 * 1. Ingest the seed Refunds article through the real ingest service and apply the judge
 *    correction (30 days -> 14 days), then classify it as a correction.
 * 2. Generate synthetic agent replies with a seeded PRNG and index them through the production
 *    indexing path (`toIndexRow` + `insertNewComments`, as backfill does). A few percent restate the
 *    refund window, some link the article, the rest cover other topics so the term and value indexes
 *    look like a real desk. Customer comments are never indexed, so the corpus is agent replies.
 * 3. Time candidate generation (`candidateIds`) and a full rescan (`scanRetraction`: candidates,
 *    load, corpus stats, scoring, exposure upsert) with no LLM, several runs each.
 * 4. Write docs/BENCH.md with the numbers, the machine and the TiDB version.
 *
 * Targets from docs/PLAN.md: candidate generation under 300 ms and a full rescore under 3 s at
 * 20,000 comments. Local TiDB is not Forge SQL; the doc says so next to the numbers.
 */
import { cpus, totalmem } from 'node:os';
import { writeFileSync } from 'node:fs';
import { performance } from 'node:perf_hooks';
import { ARTICLES } from '../seed/scenario';
import { buildTimeline, CORRECTIONS, DAY, PAGE_IDS, T0, urlsFor } from '../eval/offline';
import { freshDb, tidbAvailable } from '../test/helpers/tidb';
import { FakeSite } from '../test/helpers/fake-site';
import { Http } from '../src/platform/http';
import { MemoryKv } from '../src/platform/kv';
import { saveSettings, valueOptions, DEFAULT_SETTINGS } from '../src/platform/settings';
import type { Deps } from '../src/services/deps';
import { ingestPage } from '../src/services/ingest';
import { candidateIds, classifyChange, scanRetraction } from '../src/services/retractions';
import { toIndexRow } from '../src/services/comments';
import { insertNewComments, rebuildStats, type CommentIndexRow } from '../src/db/comments';
import { listClaimsForPage } from '../src/db/claims';
import { getClaim } from '../src/db/claims';
import { getRetraction } from '../src/db/retractions';

const arg = (name: string, fallback: number): number => {
  const i = process.argv.indexOf(`--${name}`);
  return i > 0 ? Number(process.argv[i + 1]) : fallback;
};
const N = arg('comments', 20_000);
const CANDIDATE_RUNS = arg('runs', 20);
const SCAN_RUNS = Math.max(3, Math.round(CANDIDATE_RUNS / 2));
const SEED = arg('seed', 7);
const KEEP = process.argv.includes('--keep');
const noteAt = process.argv.indexOf('--note');
const NOTE = noteAt > 0 ? process.argv[noteAt + 1] ?? '' : '';
const iso = (ms: number) => new Date(ms).toISOString();

function mulberry32(a: number): () => number {
  return () => {
    a |= 0;
    a = (a + 0x6d2b79f5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
const rnd = mulberry32(SEED);
const pick = <T>(xs: readonly T[]): T => xs[Math.floor(rnd() * xs.length)]!;

const refundUrl = urlsFor('refunds');
const TOPICS: Array<() => string> = [
  () => `You can request a full refund within 30 days of purchase. ${pick(['', `Details: ${refundUrl.url}`, `See ${refundUrl.tiny}`])}`,
  () => `Refunds are processed within 5-10 business days back to the original card.`,
  () => `Our refund policy is here: ${pick([refundUrl.url, refundUrl.help])}. Let me know if anything is unclear.`,
  () => `The refund window is ${pick(['30 days', '14 days', 'one month'])} from the purchase date, so you are ${pick(['still', 'no longer'])} eligible.`,
  () => `To reset your password, use the link within 24 hours of requesting it.`,
  () => `SAML single sign-on is available on the Premium plan and above.`,
  () => `The Standard plan includes up to ${pick(['5', '10', '25'])} users; you can add more seats from Billing.`,
  () => `Deleted projects are kept for 30 days before permanent removal.`,
  () => `Phone support runs ${pick(['9am-5pm', '8am-8pm'])}, ${pick(['Monday to Friday', 'Monday to Saturday'])}.`,
  () => `I have escalated this to our engineering team and will update you within ${pick(['2', '3', '24'])} hours.`,
  () => `Your invoice #${Math.floor(rnd() * 90000) + 10000} for $${(rnd() * 900 + 20).toFixed(2)} was sent to the billing contact.`,
  () => `Could you send a screenshot of the error and the browser version you are using?`,
  () => `Exports larger than ${pick(['2 GB', '500 MB', '10 GB'])} are split into multiple files.`,
  () => `The API rate limit is ${pick(['100', '500', '1000'])} requests per minute per token.`,
  () => `Thanks for your patience. The outage on ${pick(['Monday', 'Tuesday', 'the 4th'])} has been resolved.`,
];
const WEIGHTS = [3, 4, 2, 2, 10, 8, 10, 6, 6, 12, 10, 12, 5, 5, 5];
const TOTAL_W = WEIGHTS.reduce((a, b) => a + b, 0);
function topic(): string {
  let x = rnd() * TOTAL_W;
  for (let i = 0; i < TOPICS.length; i++) if ((x -= WEIGHTS[i]!) < 0) return TOPICS[i]!();
  return TOPICS[0]!();
}

function stats(ms: number[]): { p50: number; p95: number; max: number } {
  const s = [...ms].sort((a, b) => a - b);
  const q = (p: number) => s[Math.min(s.length - 1, Math.ceil(p * s.length) - 1)]!;
  return { p50: q(0.5), p95: q(0.95), max: s.at(-1)! };
}

async function main(): Promise<void> {
  if (!(await tidbAvailable())) {
    console.error('TiDB is not reachable on 127.0.0.1:4000. Start it with: docker run -d --name retract-tidb -p 4000:4000 pingcap/tidb:v8.5.1');
    process.exit(1);
  }
  const db = await freshDb();
  try {
    const site = new FakeSite();
    const kv = new MemoryKv();
    const correctedAt = T0 + 20 * DAY;
    let clock = iso(correctedAt);
    const d: Deps = { db, kv, http: new Http(site.transport), llmApi: null, publish: async () => undefined, enqueue: async () => undefined, now: () => clock };
    await saveSettings(kv, { spaceIds: ['9'], projectKeys: ['BENCH'] });
    site.spaces.set('9', 'KB');

    // Article history and the correction, through the real ingest and classify services.
    const timeline = buildTimeline();
    const refunds = ARTICLES.find((a) => a.key === 'refunds')!;
    const snaps = timeline.versions.get('refunds')!;
    refunds.versions.forEach((storage, i) => site.addVersion(PAGE_IDS.refunds, storage, snaps[i]!.createdAt, { title: refunds.title }));
    await ingestPage(d, PAGE_IDS.refunds);
    const corr = CORRECTIONS.find((c) => c.label === 'refunds')!;
    const v = site.addVersion(PAGE_IDS.refunds, site.pages.get(PAGE_IDS.refunds)!.versions.at(-1)!.storage.replace(corr.find, corr.replace), iso(correctedAt));
    await ingestPage(d, PAGE_IDS.refunds);
    const [claim] = (await listClaimsForPage(db, PAGE_IDS.refunds, 'pending')).filter((c) => c.toVersion === v);
    if (!claim) throw new Error('the correction produced no claim');
    const res = await classifyChange(d, 'bench', claim.id, 'correction');
    if (!res.ok || !res.retractionId) throw new Error('classification failed');
    const retraction = (await getRetraction(db, res.retractionId))!;

    // Synthetic corpus, spread over 80 days around the wrong window.
    const values = valueOptions(DEFAULT_SETTINGS);
    const start = T0 - 40 * DAY;
    const span = 80 * DAY;
    const t0 = performance.now();
    let batch: CommentIndexRow[] = [];
    for (let i = 0; i < N; i++) {
      const issueNo = Math.floor(i / 2) + 1;
      const createdAt = iso(start + Math.floor(rnd() * span));
      batch.push(
        toIndexRow(
          { issueId: String(500000 + issueNo), issueKey: `BENCH-${issueNo}`, projectId: '20000' },
          { id: String(9_000_000 + i), body: topic(), public: rnd() < 0.85, authorId: `agent-${i % 40}`, authorAccountType: 'atlassian', createdAt },
          `cust-${issueNo}`,
          values,
        ),
      );
      if (batch.length === 500 || i === N - 1) {
        await insertNewComments(db, batch, clock);
        batch = [];
        process.stdout.write(`indexed ${i + 1}/${N}\r`);
      }
    }
    await rebuildStats(db);
    const indexMs = performance.now() - t0;
    process.stdout.write('\n');

    // Candidate generation.
    const fullClaim = (await getClaim(db, retraction.claimChangeId))!;
    let candidates = 0;
    for (let i = 0; i < 3; i++) await candidateIds(d, retraction, fullClaim);
    const candMs: number[] = [];
    for (let i = 0; i < CANDIDATE_RUNS; i++) {
      const a = performance.now();
      candidates = (await candidateIds(d, retraction, fullClaim)).size;
      candMs.push(performance.now() - a);
    }

    // Full rescan: candidates, load, corpus stats, scoring, upsert.
    const scanMs: number[] = [];
    let last = { candidates: 0, exact: 0, probable: 0, possible: 0 };
    await scanRetraction(d, retraction.id);
    for (let i = 0; i < SCAN_RUNS; i++) {
      clock = iso(correctedAt + (i + 1) * 60_000);
      const a = performance.now();
      last = (await scanRetraction(d, retraction.id))!;
      scanMs.push(performance.now() - a);
    }

    const tidb = (await db.query<{ v: string }>('SELECT tidb_version() AS v'))[0]?.v.split('\n')[0] ?? 'unknown';

    // Calibration: the round trip of a query that does no work, to judge how loaded the database is.
    const ping: number[] = [];
    for (let i = 0; i < 50; i++) {
      const a = performance.now();
      await db.query('SELECT 1');
      ping.push(performance.now() - a);
    }
    const p = stats(ping);

    // Plans: every candidate query must be an index lookup, never a full scan.
    const win = [retraction.wrongSinceAt.slice(0, 19).replace('T', ' '), retraction.correctedAt.slice(0, 19).replace('T', ' ')];
    const plans: Array<[string, string, unknown[]]> = [
      ['link', 'SELECT comment_id FROM comment_link WHERE page_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at LIMIT 1000', [PAGE_IDS.refunds, ...win]],
      ['value', 'SELECT DISTINCT comment_id FROM comment_value WHERE value_key = ? AND created_at >= ? AND created_at < ? LIMIT 1000', [fullClaim.oldValueKey, ...win]],
      ['terms', 'SELECT DISTINCT comment_id FROM comment_term WHERE term IN (?) AND created_at >= ? AND created_at < ? LIMIT 500', ['refund', ...win]],
      ['own corrections', "SELECT sent_comment_id FROM exposure WHERE sent_comment_id IN ('1', '2')", []],
    ];
    const fullScans: string[] = [];
    for (const [label, q, params] of plans) {
      const rows = await db.query<Record<string, unknown>>(`EXPLAIN ${q}`, params);
      if (rows.some((r) => String(r['id']).includes('TableFullScan'))) fullScans.push(label);
    }
    const c = stats(candMs);
    const s = stats(scanMs);
    const ok = (x: number, limit: number) => (x <= limit ? 'met' : 'missed');
    const fmt = (x: number) => `${x.toFixed(0)} ms`;
    const report = `# Benchmark

Generated by \`scripts/bench.ts\` (\`npm run bench\`) on ${new Date().toISOString().slice(0, 10)}. Do not edit by hand; rerun the script.

## Setup

- ${N.toLocaleString('en-US')} agent replies indexed (customer comments are never indexed), PRNG seed ${SEED}, spread over 80 days.
- One correction: the seed Refunds article, "30 days" changed to "14 days", wrong window ${retraction.wrongSinceAt.slice(0, 10)} to ${retraction.correctedAt.slice(0, 10)}.
- Database: ${tidb} in Docker on the same machine. Forge SQL runs TiDB too, but as a shared, remote service with per-query limits, so production latency will be higher than this.
- Database round trip for \`SELECT 1\`: p50 ${p.p50.toFixed(1)} ms, p95 ${p.p95.toFixed(1)} ms (an unloaded local database answers in well under 1 ms).
- Query plans (EXPLAIN): ${fullScans.length ? `full scans in ${fullScans.join(', ')}` : 'every candidate query is an index range scan; no full table scans'}.
- Machine: ${cpus()[0]?.model ?? 'unknown CPU'}, ${cpus().length} cores, ${Math.round(totalmem() / 2 ** 30)} GB, Node ${process.version}. No LLM.${NOTE ? `\n- Conditions: ${NOTE}` : ''}

## Results

| Step | Runs | p50 | p95 | Max | Target | |
|---|---|---|---|---|---|---|
| Candidate generation (\`candidateIds\`) | ${CANDIDATE_RUNS} | ${fmt(c.p50)} | ${fmt(c.p95)} | ${fmt(c.max)} | 300 ms | ${ok(c.p95, 300)} |
| Full rescan (\`scanRetraction\`) | ${SCAN_RUNS} | ${fmt(s.p50)} | ${fmt(s.p95)} | ${fmt(s.max)} | 3,000 ms | ${ok(s.p95, 3000)} |

- Candidates found: ${candidates.toLocaleString('en-US')}. Last scan: ${last.exact} exact, ${last.probable} likely, ${last.possible} possible.
- Indexing ${N.toLocaleString('en-US')} replies with \`insertNewComments\` took ${(indexMs / 1000).toFixed(1)} s (${Math.round(N / (indexMs / 1000))} replies/s, one connection). Indexing runs in the backfill consumer, not on any user's path.
- Targets are judged on p95.
`;
    writeFileSync(new URL('../docs/BENCH.md', import.meta.url), report);
    console.log(report);
  } finally {
    if (KEEP) console.log(`kept database ${db.name}`);
    else await db.close();
  }
}

await main();
