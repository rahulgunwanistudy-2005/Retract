import { describe, expect, it } from 'vitest';
import { accountIdOf, issueKeyOf } from '../src/util/invocation';
import { ApiError, Http, path, query, retryDelay, routeTemplate, type HttpRequest, type Principal, type Product, type RetryOptions } from '../src/platform/http';
import { ConfluenceClient } from '../src/platform/confluence';
import { JiraClient } from '../src/platform/jira';
import { chooseModel, ForgeLlmClient, llmFor, ModelPicker, type LlmApi } from '../src/platform/llm';
import { MemoryKv } from '../src/platform/kv';
import { DEFAULT_SETTINGS, loadSettings, saveSettings, valueOptions } from '../src/platform/settings';

interface Call {
  product: Product;
  as: Principal;
  path: string;
  req: HttpRequest;
}

type Reply = { status: number; body?: unknown; headers?: Record<string, string> };

function fake(handler: (c: Call) => Reply | Reply[]) {
  const calls: Call[] = [];
  const queues = new Map<string, Reply[]>();
  const transport = async (product: Product, as: Principal, p: string, req: HttpRequest) => {
    const call = { product, as, path: p, req };
    calls.push(call);
    let r = handler(call);
    if (Array.isArray(r)) {
      const q = queues.get(p) ?? queues.set(p, [...r]).get(p)!;
      r = q.length > 1 ? q.shift()! : q[0]!;
    }
    const reply = r;
    return {
      status: reply.status,
      header: (n: string) => reply.headers?.[n] ?? null,
      text: async () => (reply.body === undefined ? '' : typeof reply.body === 'string' ? reply.body : JSON.stringify(reply.body)),
    };
  };
  return { transport, calls };
}

const sleeps: number[] = [];
const retry: RetryOptions = { maxAttempts: 4, baseDelayMs: 100, maxDelayMs: 1000, budgetMs: 5000, sleep: async (ms) => void sleeps.push(ms), random: () => 0.5 };

describe('http', () => {
  it('encodes path values and builds queries', () => {
    expect(path`/rest/api/3/issue/${'SUP-1'}/comment/${'a/b?c'}`).toBe('/rest/api/3/issue/SUP-1/comment/a%2Fb%3Fc');
    expect(query({ a: 1, b: undefined, c: null, d: 'x y', e: false })).toBe('?a=1&d=x%20y&e=false');
    expect(query({})).toBe('');
    expect(routeTemplate('/rest/servicedeskapi/request/SUP-12/comment?start=0')).toBe('/rest/servicedeskapi/request/:id/comment');
    expect(routeTemplate('/wiki/api/v2/pages/123456/versions')).toBe('/wiki/api/v2/pages/:id/versions');
  });

  it('computes backoff with Retry-After as the floor', () => {
    expect(retryDelay(1, null, retry)).toBe(100);
    expect(retryDelay(3, null, retry)).toBe(400);
    expect(retryDelay(10, null, retry)).toBe(1000);
    expect(retryDelay(1, '3', retry)).toBe(3000);
    expect(retryDelay(1, 'soon', retry)).toBe(100);
  });

  it('retries 429 on GET until success', async () => {
    sleeps.length = 0;
    const f = fake(() => [{ status: 429 }, { status: 429, headers: { 'Retry-After': '1' } }, { status: 200, body: { ok: true } }]);
    const http = new Http(f.transport, retry);
    expect(await http.json('jira', 'app', '/x')).toEqual({ ok: true });
    expect(f.calls).toHaveLength(3);
    expect(sleeps).toEqual([100, 1000]);
  });

  it('does not retry a POST without Retry-After, and stops at the budget', async () => {
    const f = fake(() => ({ status: 429 }));
    const http = new Http(f.transport, retry);
    await expect(http.json('jira', 'user', '/x', { method: 'POST', body: {} })).rejects.toMatchObject({ status: 429, rateLimited: true });
    expect(f.calls).toHaveLength(1);

    const g = fake(() => ({ status: 503, headers: { 'Retry-After': '4' } }));
    const tight = new Http(g.transport, { ...retry, budgetMs: 6000 });
    const res = await tight.raw('confluence', 'app', '/y', { method: 'POST' });
    expect(res.status).toBe(503);
    expect(g.calls).toHaveLength(2);
  });

  it('throws ApiError with a route template, never ids', async () => {
    const f = fake(() => ({ status: 404, body: 'nope' }));
    const err = await new Http(f.transport, retry).json('jira', 'app', '/rest/servicedeskapi/request/SUP-77/comment').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ApiError);
    expect((err as ApiError).message).toBe('GET /rest/servicedeskapi/request/:id/comment -> 404');
    expect((err as ApiError).notFound).toBe(true);
    expect((err as ApiError).forbidden).toBe(false);
    expect(await new Http(fake(() => ({ status: 204 })).transport, retry).json('jira', 'app', '/z')).toEqual({});
  });
});

const ADF = { type: 'doc', version: 1, content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Refunds within 30 days.' }] }] };

describe('confluence client', () => {
  it('reads a page with ADF body and links', async () => {
    const f = fake((c) => {
      expect(c.path).toBe('/wiki/api/v2/pages/42?body-format=atlas_doc_format&version=3');
      return { status: 200, body: { id: '42', title: 'Refunds', spaceId: '9', status: 'current', version: { number: 3, createdAt: '2026-11-01T00:00:00.000Z', authorId: 'u1', message: 'fix' }, body: { atlas_doc_format: { value: JSON.stringify(ADF) } }, _links: { base: 'https://x.atlassian.net/wiki', webui: '/spaces/KB/pages/42', tinyui: '/x/KgAAAA' } } };
    });
    const page = await new ConfluenceClient(new Http(f.transport, retry), 'user').getPage('42', { version: 3 });
    expect(page).toMatchObject({ pageId: '42', title: 'Refunds', version: { number: 3, authorId: 'u1', minorEdit: false }, webUrl: 'https://x.atlassian.net/wiki/spaces/KB/pages/42', tinyUrl: 'https://x.atlassian.net/wiki/x/KgAAAA' });
    expect(page?.body).toEqual({ format: 'adf', value: ADF });
    expect(f.calls[0]?.as).toBe('user');
  });

  it('falls back to storage when ADF is missing, and returns null on 404 or 403', async () => {
    const f = fake((c) =>
      c.path.includes('atlas_doc_format')
        ? { status: 200, body: { id: '42', title: 'T', spaceId: '9', status: 'current', version: { number: 1 }, body: {}, _links: { base: 'https://b' } } }
        : { status: 200, body: { id: '42', body: { storage: { value: '<p>Hi</p>' } } } },
    );
    const page = await new ConfluenceClient(new Http(f.transport, retry), 'app').getPage('42');
    expect(page?.body).toEqual({ format: 'storage', value: '<p>Hi</p>', baseUrl: 'https://b' });
    expect(page?.webUrl).toBeNull();
    expect(await new ConfluenceClient(new Http(fake(() => ({ status: 403 })).transport, retry), 'app').getPage('1')).toBeNull();
    await expect(new ConfluenceClient(new Http(fake(() => ({ status: 500 })).transport, retry), 'app').getPage('1')).rejects.toBeInstanceOf(ApiError);
    const bad = fake(() => ({ status: 200, body: { id: '1', title: 'T', spaceId: '9', status: 'current', body: { atlas_doc_format: { value: '{not json' } } } }));
    expect((await new ConfluenceClient(new Http(bad.transport, retry), 'app').getPage('1'))?.body).toBeNull();
  });

  it('follows version cursors and sorts newest first', async () => {
    const f = fake((c) =>
      c.path.includes('cursor')
        ? { status: 200, body: { results: [{ number: 1, createdAt: '2026-01-01T00:00:00.000Z' }] } }
        : { status: 200, body: { results: [{ number: 2 }, { number: 3, minorEdit: true }], _links: { next: '/wiki/api/v2/pages/42/versions?cursor=abc' } } },
    );
    const versions = await new ConfluenceClient(new Http(f.transport, retry), 'app').listVersions('42');
    expect(versions.map((v) => v.number)).toEqual([3, 2, 1]);
    expect(versions[0]?.minorEdit).toBe(true);
    expect(f.calls[0]?.path).toBe('/wiki/api/v2/pages/42/versions?limit=50&sort=-modified-date');
  });

  it('reads a space key', async () => {
    const c = new ConfluenceClient(new Http(fake(() => ({ status: 200, body: { key: 'KB' } })).transport, retry), 'app');
    expect(await c.getSpaceKey('9')).toBe('KB');
    expect(await new ConfluenceClient(new Http(fake(() => ({ status: 404 })).transport, retry), 'app').getSpaceKey('9')).toBeNull();
  });
});

describe('jira client', () => {
  const comment = (id: string, pub = true) => ({ id, body: `body ${id}`, public: pub, author: { accountId: 'a1' }, created: { epochMillis: Date.UTC(2026, 10, 1) } });

  it('pages request comments', async () => {
    const f = fake((c) =>
      c.path.includes('start=0')
        ? { status: 200, body: { values: [comment('1'), comment('2', false)], isLastPage: false } }
        : { status: 200, body: { values: [comment('3')], isLastPage: true } },
    );
    const j = new JiraClient(new Http(f.transport, retry), 'app');
    const all = await j.allRequestComments('SUP-1');
    expect(all.map((c) => [c.id, c.public])).toEqual([['1', true], ['2', false], ['3', true]]);
    expect(all[0]).toMatchObject({ authorId: 'a1', createdAt: '2026-11-01T00:00:00.000Z' });
    expect(f.calls[0]?.path).toBe('/rest/servicedeskapi/request/SUP-1/comment?start=0&limit=100');
    const pub = fake(() => ({ status: 200, body: { values: [] } }));
    const page = await new JiraClient(new Http(pub.transport, retry), 'app').requestComments('SUP-1', { publicOnly: true });
    expect(pub.calls[0]?.path).toBe('/rest/servicedeskapi/request/SUP-1/comment?start=0&limit=50&public=true&internal=false');
    expect(page.isLast).toBe(true);
  });

  it('posts a comment as the user', async () => {
    const f = fake((c) => ({ status: 201, body: { ...comment('9'), body: (c.req.body as { body: string }).body, created: { iso8601: '2026-11-19T10:00:00+0000' } } }));
    const posted = await new JiraClient(new Http(f.transport, retry), 'user').postRequestComment('SUP-1', 'Correction', true);
    expect(posted).toMatchObject({ id: '9', body: 'Correction', createdAt: '2026-11-19T10:00:00.000Z' });
    expect(f.calls[0]).toMatchObject({ as: 'user', req: { method: 'POST', body: { body: 'Correction', public: true } } });
  });

  it('reads reporter, service desks, search pages, permissions', async () => {
    const f = fake((c) => {
      if (c.path.startsWith('/rest/servicedeskapi/request/SUP-1')) return { status: 200, body: { reporter: { accountId: 'cust' } } };
      if (c.path.startsWith('/rest/servicedeskapi/request/')) return { status: 404 };
      if (c.path.startsWith('/rest/servicedeskapi/servicedesk'))
        return c.path.includes('start=0')
          ? { status: 200, body: { values: [{ id: 1, projectId: 10, projectKey: 'SUP', projectName: 'Support' }], isLastPage: false } }
          : { status: 200, body: { values: [{ id: 2, projectId: 11, projectKey: 'HR', projectName: 'HR' }], isLastPage: true } };
      if (c.path.startsWith('/rest/api/3/search/jql'))
        return c.path.includes('nextPageToken')
          ? { status: 200, body: { issues: [], isLast: true } }
          : { status: 200, body: { issues: [{ id: 5, key: 'SUP-5', fields: { project: { id: 10, key: 'SUP' }, updated: '2026-11-02T00:00:00.000+0000' } }], nextPageToken: 't1', isLast: false } };
      if (c.path.startsWith('/rest/api/3/mypermissions')) return { status: 200, body: { permissions: { ADMINISTER: { havePermission: false }, SERVICEDESK_AGENT: { havePermission: true } } } };
      return { status: 500 };
    });
    const j = new JiraClient(new Http(f.transport, retry), 'user');
    expect(await j.requestReporter('SUP-1')).toBe('cust');
    expect(await j.requestReporter('SUP-2')).toBeNull();
    expect((await j.serviceDesks()).map((s) => s.projectKey)).toEqual(['SUP', 'HR']);
    const page = await j.search('project = SUP ORDER BY updated', null);
    expect(page).toEqual({ issues: [{ id: '5', key: 'SUP-5', projectId: '10', projectKey: 'SUP', updated: '2026-11-02T00:00:00.000Z' }], nextPageToken: 't1' });
    expect((await j.search('x', 't1')).nextPageToken).toBeNull();
    expect(await j.myPermissions(['ADMINISTER', 'SERVICEDESK_AGENT'], { projectKey: 'SUP' })).toEqual({ ADMINISTER: false, SERVICEDESK_AGENT: true });
    expect(f.calls.at(-1)?.path).toBe('/rest/api/3/mypermissions?permissions=ADMINISTER%2CSERVICEDESK_AGENT&projectKey=SUP');
  });
});

describe('llm', () => {
  const api = (models: string[], reply: unknown = 'ok'): LlmApi & { listed: number } => {
    const a = {
      listed: 0,
      async list() {
        a.listed++;
        return { models: [...models.map((model) => ({ model, status: 'active' })), { model: 'claude-old-haiku', status: 'deprecated' }] };
      },
      async chat() {
        return { choices: [{ message: { content: reply as string } }], usage: { input_tokens: 10, output_tokens: 5 } };
      },
    };
    return a;
  };

  it('chooses models by role', () => {
    const active = ['claude-haiku-4-5', 'claude-sonnet-4-5', 'claude-sonnet-5', 'claude-opus-5'];
    expect(chooseModel(active, 'fast')).toBe('claude-haiku-4-5');
    expect(chooseModel(active, 'quality')).toBe('claude-sonnet-5');
    expect(chooseModel(['claude-opus-5'], 'fast')).toBe('claude-opus-5');
    expect(chooseModel([], 'fast')).toBeNull();
  });

  it('caches the model list for an hour', async () => {
    const a = api(['claude-haiku-4-5']);
    const kv = new MemoryKv();
    let now = 0;
    const p = new ModelPicker(a, kv, () => now);
    expect(await p.pickModel('fast')).toBe('claude-haiku-4-5');
    now = 59 * 60 * 1000;
    await p.pickModel('quality');
    expect(a.listed).toBe(1);
    now = 61 * 60 * 1000;
    await p.pickModel('fast');
    expect(a.listed).toBe(2);
  });

  it('returns null when disabled, empty, or list fails', async () => {
    expect(await llmFor(api(['claude-haiku-4-5']), new MemoryKv(), 'fast', false)).toBeNull();
    expect(await llmFor(api([]), new MemoryKv(), 'fast', true)).toBeNull();
    const broken: LlmApi = { list: async () => Promise.reject(new Error('module missing')), chat: async () => Promise.reject(new Error('x')) };
    expect(await llmFor(broken, new MemoryKv(), 'fast', true)).toBeNull();
  });

  it('completes and tracks usage, joining text parts', async () => {
    const c = (await llmFor(api(['claude-haiku-4-5'], '{"a":1}'), new MemoryKv(), 'fast', true))!;
    expect(await c.complete({ system: 's', user: 'u' })).toBe('{"a":1}');
    expect(c.usage).toEqual({ calls: 1, inputTokens: 10, outputTokens: 5 });
    const parts = new ForgeLlmClient(api(['m'], [{ type: 'text', text: 'a' }, { type: 'text', text: 'b' }]), 'm');
    expect(await parts.complete({ system: 's', user: 'u', maxTokens: 5 })).toBe('ab');
  });
});

describe('settings', () => {
  it('defaults, merges, validates', async () => {
    const kv = new MemoryKv();
    expect(await loadSettings(kv)).toEqual(DEFAULT_SETTINGS);
    const s = await saveSettings(kv, { projectKeys: ['SUP'], spaceIds: ['123'] });
    expect(s.projectKeys).toEqual(['SUP']);
    expect((await loadSettings(kv)).spaceIds).toEqual(['123']);
    await expect(saveSettings(kv, { projectKeys: ['bad key'] })).rejects.toThrow();
    await kv.set('settings:v1', { retentionDays: 1 });
    expect(await loadSettings(kv)).toEqual(DEFAULT_SETTINGS);
    expect(valueOptions(DEFAULT_SETTINGS)).toMatchObject({ dollarCurrency: 'USD', dateOrder: 'MDY' });
  });
});

describe('function invocation arguments', () => {
  it('reads the caller from the principal, never from the payload', () => {
    expect(accountIdOf({ principal: { accountId: 'u1' } })).toBe('u1');
    expect(accountIdOf({ accountId: 'u1' } as never)).toBeUndefined();
    expect(accountIdOf(undefined)).toBeUndefined();
  });

  it('uses the open request only when the model named no valid key', () => {
    const context = { jira: { issueKey: 'HELP-2' } };
    expect(issueKeyOf({ issueKey: ' HELP-1 ', context })).toBe('HELP-1');
    expect(issueKeyOf({ issueKey: 'this request', context })).toBe('HELP-2');
    expect(issueKeyOf({ context: { jira: { issueKey: 1 } } })).toBeUndefined();
  });
});
