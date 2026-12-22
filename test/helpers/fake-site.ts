/**
 * An in-memory Atlassian site behind the `Transport` contract: Confluence v2 pages with history,
 * JSM requests with comments, enhanced JQL search and mypermissions. It answers only the routes
 * the clients use, with the response shapes from the REST docs, so services run unchanged.
 */
import type { HttpRequest, HttpResponse, Principal, Product, Transport } from '../../src/platform/http';
import { tinyFor } from '../../eval/offline';

export interface FakeVersion {
  number: number;
  createdAt: string;
  authorId: string;
  message: string;
  storage: string;
}

export interface FakePage {
  id: string;
  title: string;
  spaceId: string;
  versions: FakeVersion[];
}

export interface FakeComment {
  id: string;
  body: string;
  public: boolean;
  authorId: string;
  accountType: 'atlassian' | 'customer' | 'app';
  createdAt: string;
}

export interface FakeRequest {
  id: string;
  key: string;
  projectId: string;
  projectKey: string;
  reporterId: string;
  createdAt: string;
  comments: FakeComment[];
}

export interface FakeUser {
  admin: boolean;
  agentProjects: string[];
  hiddenPages?: string[];
  /** Pages this user may edit; undefined means every visible page. */
  editPages?: string[];
}

export class FakeSite {
  readonly base = 'https://demo.atlassian.net/wiki';
  readonly pages = new Map<string, FakePage>();
  readonly spaces = new Map<string, string>();
  readonly requests = new Map<string, FakeRequest>();
  readonly users = new Map<string, FakeUser>();
  readonly customers = new Map<string, { name: string; onDesk: boolean }>();
  readonly projects: Array<{ id: string; key: string; name: string }> = [];
  currentUser = 'agent-1';
  clock = '2026-11-01T00:00:00.000Z';
  posts = 0;
  /** Status to return for the next N comment POSTs (failure injection). */
  failPosts: { status: number; count: number } | null = null;
  /** Status to return for the next N requests of any kind (rate-limit injection). */
  throttle: { status: number; count: number; retryAfter?: string } | null = null;
  private nextId = 90000;
  /** When set, every write advances the clock by this many ms, as a real site's timestamps would. */
  autoAdvance = 0;

  private tick(): string {
    if (this.autoAdvance) this.clock = new Date(Date.parse(this.clock) + this.autoAdvance).toISOString();
    return this.clock;
  }

  addVersion(pageId: string, storage: string, createdAt: string, meta: { title?: string; spaceId?: string; message?: string; authorId?: string } = {}): number {
    const page = this.pages.get(pageId) ?? { id: pageId, title: meta.title ?? `Page ${pageId}`, spaceId: meta.spaceId ?? '9', versions: [] };
    const number = page.versions.length + 1;
    page.versions.push({ number, createdAt, authorId: meta.authorId ?? 'editor-1', message: meta.message ?? '', storage });
    this.pages.set(pageId, page);
    return number;
  }

  addRequest(r: Omit<FakeRequest, 'comments'>): FakeRequest {
    const req = { ...r, comments: [] };
    this.requests.set(r.key, req);
    return req;
  }

  addComment(issueKey: string, c: Omit<FakeComment, 'id'> & { id?: string }): FakeComment {
    const req = this.requests.get(issueKey)!;
    const comment = { ...c, id: c.id ?? String(this.nextId++) };
    req.comments.push(comment);
    return comment;
  }

  readonly transport: Transport = async (product, as, p, req) => this.handle(product, as, p, req);

  private async handle(product: Product, as: Principal, p: string, req: HttpRequest): Promise<HttpResponse> {
    if (this.throttle && this.throttle.count > 0) {
      this.throttle.count--;
      return reply(this.throttle.status, { message: 'slow down' }, this.throttle.retryAfter ? { 'Retry-After': this.throttle.retryAfter } : {});
    }
    const url = new URL(p, 'https://x');
    const q = url.searchParams;
    const parts = url.pathname.split('/').filter(Boolean).map(decodeURIComponent);
    const method = req.method ?? 'GET';
    const user = as === 'user' ? this.users.get(this.currentUser) ?? { admin: false, agentProjects: [] } : null;

    if (product === 'confluence') {
      // /wiki/api/v2/pages/{id}[/versions] | /wiki/api/v2/spaces/{id}
      if (url.pathname === '/wiki/rest/api/space' && method === 'POST') {
        const id = String(this.nextId++);
        this.spaces.set(id, (req.body as { key: string }).key);
        return reply(200, { id: Number(id), key: (req.body as { key: string }).key });
      }
      if (parts[3] === 'spaces' && !parts[4]) {
        return reply(200, { results: [...this.spaces].map(([id, key]) => ({ id, key, name: key })), _links: {} });
      }
      if (parts[3] === 'spaces') {
        const key = this.spaces.get(parts[4]!);
        return key ? reply(200, { id: parts[4], key }) : reply(404, {});
      }
      if (parts[3] === 'pages' && !parts[4] && method === 'POST') {
        const body = req.body as { spaceId: string; title: string; body: { value: string } };
        if ([...this.pages.values()].some((p) => p.title === body.title && p.spaceId === body.spaceId)) return reply(400, { message: 'title exists' });
        const id = String(this.nextId++);
        this.addVersion(id, body.body.value, this.tick(), { title: body.title, spaceId: body.spaceId, authorId: this.currentUser });
        return reply(200, { id, version: { number: 1 }, _links: { base: this.base, webui: `/spaces/KB/pages/${id}`, tinyui: `/x/${tinyFor(id)}` } });
      }
      if (parts[3] === 'pages' && parts[4] && !parts[5] && method === 'PUT') {
        const page = this.pages.get(parts[4]);
        const body = req.body as { body: { value: string }; version: { number: number; message?: string } };
        if (!page) return reply(404, {});
        if (body.version.number !== page.versions.length + 1) return reply(409, { message: 'version conflict' });
        this.addVersion(page.id, body.body.value, this.tick(), { message: body.version.message ?? '', authorId: this.currentUser });
        return reply(200, { id: page.id, version: { number: body.version.number } });
      }
      const page = this.pages.get(parts[4]!);
      if (!page || user?.hiddenPages?.includes(page.id)) return reply(404, {});
      if (parts[5] === 'operations') {
        const canEdit = !user || user.editPages === undefined || user.editPages.includes(page.id);
        return reply(200, { operations: [{ operation: 'read', targetType: 'page' }, ...(canEdit ? [{ operation: 'update', targetType: 'page' }] : [])] });
      }
      if (parts[5] === 'versions') {
        return reply(200, { results: [...page.versions].reverse().map(({ storage: _s, ...v }) => v), _links: {} });
      }
      const n = q.get('version') ? Number(q.get('version')) : page.versions.length;
      const v = page.versions[n - 1];
      if (!v) return reply(404, {});
      const fmt = q.get('body-format');
      return reply(200, {
        id: page.id,
        title: page.title,
        spaceId: page.spaceId,
        status: n === page.versions.length ? 'current' : 'historical',
        version: { number: v.number, createdAt: v.createdAt, authorId: v.authorId, message: v.message, minorEdit: false },
        body: fmt === 'storage' ? { storage: { value: v.storage, representation: 'storage' } } : {},
        _links: { base: this.base, webui: `/spaces/KB/pages/${page.id}`, tinyui: `/x/${tinyFor(page.id)}` },
      });
    }

    // Jira
    if (url.pathname === '/rest/api/3/myself') return reply(200, { accountId: this.currentUser });
    if (url.pathname === '/rest/api/3/project' && method === 'POST') {
      const body = req.body as { key: string; name: string };
      const project = { id: '10000', key: body.key, name: body.name };
      this.projects.push(project);
      return reply(201, { id: Number(project.id), key: project.key });
    }
    if (parts[0] === 'rest' && parts[1] === 'servicedeskapi') {
      if (parts[2] === 'customer' && method === 'POST') {
        const body = req.body as { displayName: string; email: string };
        const accountId = `customer:${body.email}`;
        this.customers.set(accountId, { name: body.displayName, onDesk: false });
        return reply(201, { accountId, displayName: body.displayName });
      }
      if (parts[2] === 'servicedesk' && parts[4] === 'customer' && method === 'POST') {
        for (const id of (req.body as { accountIds: string[] }).accountIds) this.customers.get(id)!.onDesk = true;
        return reply(204, null);
      }
      if (parts[2] === 'servicedesk' && parts[4] === 'requesttype' && !parts[5]) {
        return reply(200, { values: [{ id: '20', name: 'Report a problem', portalId: parts[3] }, { id: '21', name: 'Ask a question', portalId: parts[3] }], isLastPage: true });
      }
      if (parts[2] === 'servicedesk' && parts[6] === 'field') {
        const base = ['summary', 'description'].map((fieldId) => ({ fieldId, required: true }));
        return reply(200, { requestTypeFields: parts[5] === '21' ? base : [...base, { fieldId: 'priority', required: true }] });
      }
      if (parts[2] === 'servicedesk' && this.projects.length) {
        return reply(200, { values: this.projects.map((x, i) => ({ id: String(i + 1), projectId: x.id, projectKey: x.key, projectName: x.name })), isLastPage: true });
      }
      if (parts[2] === 'servicedesk') {
        const keys = [...new Set([...this.requests.values()].map((r) => `${r.projectId}:${r.projectKey}`))];
        return reply(200, { values: keys.map((k, i) => ({ id: String(i + 1), projectId: k.split(':')[0], projectKey: k.split(':')[1], projectName: k.split(':')[1] })), isLastPage: true });
      }
      if (parts[2] === 'request' && !parts[3] && method === 'POST') {
        const body = req.body as { raiseOnBehalfOf: string; requestFieldValues: { summary: string } };
        // The API takes an account id of a customer on the desk, not an email address.
        if (!this.customers.get(body.raiseOnBehalfOf)?.onDesk) return reply(400, { errorMessage: 'not a customer of this service desk' });
        const n = this.requests.size + 1;
        const projectKey = this.projects[0]?.key ?? 'DEMO';
        const created = this.addRequest({ id: String(70000 + n), key: `${projectKey}-${n}`, projectId: '10000', projectKey, reporterId: body.raiseOnBehalfOf, createdAt: this.tick() });
        return reply(201, { issueId: created.id, issueKey: created.key });
      }
      const r = this.requests.get(parts[3]!);
      if (!r) return reply(404, {});
      if (user && !user.admin && !user.agentProjects.includes(r.projectKey)) return reply(403, {});
      if (parts[4] !== 'comment') return reply(200, { issueId: r.id, issueKey: r.key, reporter: { accountId: r.reporterId } });
      if (method === 'POST') {
        if (this.failPosts && this.failPosts.count > 0) {
          this.failPosts.count--;
          return reply(this.failPosts.status, { errorMessage: 'injected' });
        }
        const body = req.body as { body: string; public: boolean };
        this.posts++;
        const c = this.addComment(r.key, { body: body.body, public: body.public, authorId: as === 'user' ? this.currentUser : 'retract-app', accountType: as === 'user' ? 'atlassian' : 'app', createdAt: this.autoAdvance ? this.tick() : this.clock });
        return reply(201, dto(c));
      }
      const start = Number(q.get('start') ?? 0);
      const limit = Number(q.get('limit') ?? 50);
      let list = [...r.comments].sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      if (q.get('public') === 'true' && q.get('internal') === 'false') list = list.filter((c) => c.public);
      const page = list.slice(start, start + limit);
      return reply(200, { start, limit, size: page.length, isLastPage: start + limit >= list.length, values: page.map(dto) });
    }
    // Only the platform comment list says what kind of account wrote a comment, as on a real site.
    if (parts[2] === '3' && parts[3] === 'issue' && parts[5] === 'comment') {
      const r = this.requests.get(parts[4]!);
      if (!r) return reply(404, {});
      const startAt = Number(q.get('startAt') ?? 0);
      const comments = r.comments.slice(startAt, startAt + Number(q.get('maxResults') ?? 50));
      return reply(200, { startAt, total: r.comments.length, comments: comments.map((c) => ({ id: c.id, author: { accountId: c.authorId, accountType: c.accountType }, jsdPublic: c.public })) });
    }
    if (url.pathname === '/rest/api/3/search/jql') {
      const projects = /project in \(([^)]*)\)/.exec(q.get('jql') ?? '')?.[1]?.split(',').map((s) => s.trim().replace(/"/g, '')) ?? [];
      const all = [...this.requests.values()].filter((r) => projects.includes(r.projectKey)).sort((a, b) => a.createdAt.localeCompare(b.createdAt));
      const start = Number(q.get('nextPageToken') ?? 0);
      const max = Number(q.get('maxResults') ?? 50);
      const page = all.slice(start, start + max);
      const isLast = start + max >= all.length;
      return reply(200, { issues: page.map((r) => ({ id: r.id, key: r.key, fields: { project: { id: r.projectId, key: r.projectKey }, updated: r.createdAt } })), ...(isLast ? {} : { nextPageToken: String(start + max) }), isLast });
    }
    if (url.pathname === '/rest/api/3/mypermissions') {
      const keys = (q.get('permissions') ?? '').split(',');
      const project = q.get('projectKey') ?? (q.get('issueKey') ? this.requests.get(q.get('issueKey')!)?.projectKey : undefined);
      const perms: Record<string, { havePermission: boolean }> = {};
      for (const k of keys) {
        const have = k === 'ADMINISTER' ? Boolean(user?.admin) : k === 'SERVICEDESK_AGENT' ? Boolean(user && (project ? user.agentProjects.includes(project) : user.agentProjects.length > 0)) : false;
        perms[k] = { havePermission: as === 'app' ? true : have };
      }
      return reply(200, { permissions: perms });
    }
    return reply(404, {});
  }
}

function dto(c: FakeComment) {
  return { id: c.id, body: c.body, public: c.public, author: { accountId: c.authorId }, created: { iso8601: c.createdAt, epochMillis: Date.parse(c.createdAt) } };
}

function reply(status: number, body: unknown, headers: Record<string, string> = {}): HttpResponse {
  return { status, header: (n) => headers[n] ?? null, text: async () => JSON.stringify(body) };
}
