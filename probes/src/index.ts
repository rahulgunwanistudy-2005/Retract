/**
 * Phase 0 probes for Retract. Throwaway: answers platform questions, never shipped.
 *
 * Event triggers record payloads to KVS. A web trigger runs one probe per request:
 *   GET <webtrigger-url>?p=events
 *   GET <webtrigger-url>?p=confluence&pageId=123
 *   GET <webtrigger-url>?p=jsm&issueKey=SUP-1[&post=1]
 *   GET <webtrigger-url>?p=llm
 *   GET <webtrigger-url>?p=sql
 * Every probe returns JSON describing what worked, with status codes, so results can be pasted
 * into docs/PLATFORM.md.
 */
import api, { route } from '@forge/api';
import { kvs } from '@forge/kvs';
import { chat, list } from '@forge/llm';
import { migrationRunner, sql } from '@forge/sql';

type Json = Record<string, unknown>;

interface WebRequest {
  queryParameters?: Record<string, string[] | undefined>;
}

const MARKER = '[retract-probe]';

export async function onEvent(event: Json, context: Json): Promise<void> {
  const seen = ((await kvs.get<Json[]>('events')) ?? []).slice(-19);
  seen.push({ at: new Date().toISOString(), eventType: event['eventType'], keys: Object.keys(event), event: redact(event), contextKeys: Object.keys(context ?? {}) });
  await kvs.set('events', seen);
  console.log(`probe event ${String(event['eventType'])}`);
}

/** Keep structure, drop long text so customer content is not stored. */
function redact(v: unknown, depth = 0): unknown {
  if (depth > 6) return '...';
  if (typeof v === 'string') return v.length > 80 ? `${v.slice(0, 80)}...(${v.length})` : v;
  if (Array.isArray(v)) return v.slice(0, 5).map((x) => redact(x, depth + 1));
  if (v && typeof v === 'object') return Object.fromEntries(Object.entries(v).map(([k, x]) => [k, redact(x, depth + 1)]));
  return v;
}

export async function probe(request: WebRequest): Promise<{ statusCode: number; headers: Record<string, string[]>; body: string }> {
  const q = (k: string): string | undefined => request.queryParameters?.[k]?.[0];
  let result: unknown;
  try {
    switch (q('p')) {
      case 'events':
        result = await kvs.get('events');
        break;
      case 'confluence':
        result = await probeConfluence(q('pageId') ?? '');
        break;
      case 'jsm':
        result = await probeJsm(q('issueKey') ?? '', q('post') === '1');
        break;
      case 'llm':
        result = await probeLlm(q('model'));
        break;
      case 'sql':
        result = await probeSql();
        break;
      default:
        result = { error: 'unknown probe', probes: ['events', 'confluence', 'jsm', 'llm', 'sql'] };
    }
  } catch (e) {
    result = { error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
  }
  return { statusCode: 200, headers: { 'Content-Type': ['application/json'] }, body: JSON.stringify(result, null, 2) };
}

async function fetchJson(call: Promise<{ status: number; text: () => Promise<string> }>): Promise<{ status: number; json: Json | null; error?: string }> {
  const res = await call;
  const text = await res.text();
  try {
    return { status: res.status, json: JSON.parse(text) as Json };
  } catch {
    return { status: res.status, json: null, error: text.slice(0, 300) };
  }
}

/** Probes 1, 2, 4 (tiny link): asApp Confluence access from a Jira-required app; historical bodies by version. */
async function probeConfluence(pageId: string): Promise<Json> {
  if (!pageId) return { error: 'pass pageId' };
  const c = api.asApp();
  const current = await fetchJson(c.requestConfluence(route`/wiki/api/v2/pages/${pageId}?body-format=atlas_doc_format`));
  const versions = await fetchJson(c.requestConfluence(route`/wiki/api/v2/pages/${pageId}/versions?limit=50`));
  const v1 = await fetchJson(c.requestConfluence(route`/wiki/rest/api/content/${pageId}?expand=version`));
  const nums = ((versions.json?.['results'] as Json[] | undefined) ?? []).map((v) => Number(v['number'])).filter(Number.isFinite);
  const perVersion: Json[] = [];
  for (const n of nums.slice(0, 5)) {
    const v = String(n);
    const adf = await fetchJson(c.requestConfluence(route`/wiki/api/v2/pages/${pageId}?version=${v}&body-format=atlas_doc_format`));
    const storage = await fetchJson(c.requestConfluence(route`/wiki/api/v2/pages/${pageId}?version=${v}&body-format=storage`));
    const hist = await fetchJson(c.requestConfluence(route`/wiki/rest/api/content/${pageId}?status=historical&version=${v}&expand=body.storage,body.atlas_doc_format,version`));
    const bodyOf = (r: { json: Json | null }, fmt: string): number => {
      const body = r.json?.['body'] as Json | undefined;
      const val = (body?.[fmt] as Json | undefined)?.['value'];
      return typeof val === 'string' ? val.length : -1;
    };
    perVersion.push({
      version: n,
      v2Adf: { status: adf.status, bodyChars: bodyOf(adf, 'atlas_doc_format'), returnedVersion: (adf.json?.['version'] as Json | undefined)?.['number'] },
      v2Storage: { status: storage.status, bodyChars: bodyOf(storage, 'storage') },
      v1Historical: { status: hist.status, storageChars: bodyOf(hist, 'storage'), adfChars: bodyOf(hist, 'atlas_doc_format') },
    });
  }
  return {
    probe: 'confluence',
    current: { status: current.status, title: current.json?.['title'], spaceId: current.json?.['spaceId'], version: current.json?.['version'], error: current.error },
    versions: { status: versions.status, numbers: nums, sample: (versions.json?.['results'] as Json[] | undefined)?.[0] },
    v1: { status: v1.status, tinyui: ((v1.json?.['_links'] as Json | undefined)?.['tinyui']), webui: ((v1.json?.['_links'] as Json | undefined)?.['webui']) },
    perVersion,
  };
}

/** Probe 3: read public-only JSM comments; post public and internal comments. */
async function probeJsm(issueKey: string, post: boolean): Promise<Json> {
  if (!issueKey) return { error: 'pass issueKey' };
  const c = api.asApp();
  const publicOnly = await fetchJson(c.requestJira(route`/rest/servicedeskapi/request/${issueKey}/comment?public=true&internal=false`));
  const all = await fetchJson(c.requestJira(route`/rest/servicedeskapi/request/${issueKey}/comment`));
  const jira = await fetchJson(c.requestJira(route`/rest/api/3/issue/${issueKey}/comment?expand=properties&maxResults=5`));
  const shape = (r: { json: Json | null }): unknown =>
    ((r.json?.['values'] as Json[] | undefined) ?? (r.json?.['comments'] as Json[] | undefined) ?? []).slice(0, 3).map((x) => ({
      id: x['id'],
      public: x['public'],
      authorAccountType: ((x['author'] as Json | undefined)?.['accountType']),
      created: x['created'],
      bodyType: typeof x['body'],
      properties: x['properties'],
    }));
  const out: Json = {
    probe: 'jsm',
    publicOnly: { status: publicOnly.status, size: publicOnly.json?.['size'], sample: shape(publicOnly), error: publicOnly.error },
    all: { status: all.status, size: all.json?.['size'], sample: shape(all) },
    jiraComments: { status: jira.status, total: jira.json?.['total'], sample: shape(jira) },
  };
  if (post) {
    const pub = await fetchJson(c.requestJira(route`/rest/servicedeskapi/request/${issueKey}/comment`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: `${MARKER} public probe`, public: true }) }));
    const internal = await fetchJson(c.requestJira(route`/rest/servicedeskapi/request/${issueKey}/comment`, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ body: `${MARKER} internal probe`, public: false }) }));
    out['postPublic'] = { status: pub.status, id: pub.json?.['id'], public: pub.json?.['public'], error: pub.error };
    out['postInternal'] = { status: internal.status, id: internal.json?.['id'], public: internal.json?.['public'], error: internal.error };
  }
  return out;
}

/** Probe 5: model IDs, JSON reliability, latency, token usage. */
async function probeLlm(requested?: string): Promise<Json> {
  const models = await list();
  const active = models.models.filter((m) => m.status === 'active').map((m) => m.model);
  const model = requested ?? active.find((m) => /haiku/.test(m)) ?? active.find((m) => /sonnet/.test(m)) ?? active[0];
  if (!model) return { probe: 'llm', models };
  const runs: Json[] = [];
  for (let i = 0; i < 5; i++) {
    const t = Date.now();
    try {
      const r = await chat({
        model,
        max_completion_tokens: 200,
        messages: [
          { role: 'system', content: 'Reply with one JSON object and nothing else.' },
          { role: 'user', content: 'Before: "Refunds within 30 days." After: "Refunds within 14 days." Reply as {"isFactualChange": boolean, "subject": string, "oldClaim": string, "newClaim": string}' },
        ],
      });
      const content = r.choices[0]?.message.content;
      const text = typeof content === 'string' ? content : (content ?? []).map((p) => p.text).join('');
      let parsed = false;
      try {
        JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
        parsed = true;
      } catch {
        parsed = false;
      }
      runs.push({ ms: Date.now() - t, parsed, usage: r.usage, finish: r.choices[0]?.finish_reason, sample: i === 0 ? text.slice(0, 200) : undefined });
    } catch (e) {
      runs.push({ ms: Date.now() - t, error: e instanceof Error ? e.message : String(e) });
    }
  }
  return { probe: 'llm', models: models.models, used: model, runs };
}

/** Probe 7: migrations, indexes, FULLTEXT, BINARY(16) UUIDs, query shapes. */
async function probeSql(): Promise<Json> {
  const out: Json = { probe: 'sql' };
  const step = async (name: string, fn: () => Promise<unknown>): Promise<void> => {
    const t = Date.now();
    try {
      out[name] = { ok: true, ms: Date.now() - t, result: redact(await fn()) };
    } catch (e) {
      out[name] = { ok: false, ms: Date.now() - t, error: e instanceof Error ? `${e.name}: ${e.message}` : String(e) };
    }
  };
  await step('migrate', () =>
    migrationRunner
      .enqueue('p001_comment_value', 'CREATE TABLE IF NOT EXISTS probe_comment_value (comment_id VARCHAR(32) NOT NULL, value_key VARCHAR(255) NOT NULL, created_at DATETIME(3) NOT NULL, PRIMARY KEY (comment_id, value_key))')
      .enqueue('p002_idx', 'CREATE INDEX idx_probe_value ON probe_comment_value (value_key, created_at)')
      .enqueue('p003_uuid', 'CREATE TABLE IF NOT EXISTS probe_uuid (id BINARY(16) NOT NULL PRIMARY KEY, label VARCHAR(64))')
      .run(),
  );
  await step('fulltext', () => sql.executeDDL('CREATE TABLE IF NOT EXISTS probe_ft (id INT PRIMARY KEY, body TEXT, FULLTEXT KEY ft_body (body))'));
  await step('insert', () =>
    sql.prepare('INSERT INTO probe_comment_value (comment_id, value_key, created_at) VALUES (?, ?, ?) ON DUPLICATE KEY UPDATE created_at = VALUES(created_at)').bindParams('c1', 'dur:P30D', '2026-11-19 10:00:00.000').execute(),
  );
  await step('uuidInsert', () => sql.prepare('INSERT IGNORE INTO probe_uuid (id, label) VALUES (UUID_TO_BIN(UUID()), ?)').bindParams('x').execute());
  await step('indexedSelect', () =>
    sql.prepare('SELECT comment_id FROM probe_comment_value WHERE value_key = ? AND created_at >= ? AND created_at < ? LIMIT 500').bindParams('dur:P30D', '2026-11-01 00:00:00', '2026-12-01 00:00:00').execute(),
  );
  await step('explain', () => sql.executeRaw("EXPLAIN SELECT comment_id FROM probe_comment_value WHERE value_key = 'dur:P30D'"));
  await step('unionShape', () =>
    sql.executeRaw("SELECT comment_id FROM probe_comment_value WHERE value_key = 'dur:P30D' UNION SELECT comment_id FROM probe_comment_value WHERE value_key = 'dur:P14D'"),
  );
  return out;
}
