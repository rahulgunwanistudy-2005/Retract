/**
 * Confluence Cloud REST v2 (developer.atlassian.com/cloud/confluence/rest/v2/, read 19 Nov 2026):
 *   GET /wiki/api/v2/pages/{id}?body-format=atlas_doc_format|storage&version=N   (read:page:confluence)
 *   GET /wiki/api/v2/pages/{id}/versions?cursor=&limit=&sort=                      (read:page:confluence)
 *   GET /wiki/api/v2/spaces/{id}                                                    (read:space:confluence)
 *   GET /wiki/api/v2/spaces?limit=&cursor=                                          (read:space:confluence)
 *   GET /wiki/api/v2/pages/{id}/operations -> { operations: [{ operation, targetType }] }
 * Whether `version=N` returns historical bodies from a Jira-required app is probe 2; the client
 * falls back to storage format when ADF is missing so either answer works.
 */
import type { AdfNode, PageBody } from '@retract/engine';
import { ApiError, path, query, type Http, type Principal } from './http';

export interface PageVersionMeta {
  number: number;
  createdAt: string;
  authorId: string | null;
  message: string;
  minorEdit: boolean;
}

export interface PageWithBody {
  pageId: string;
  title: string;
  spaceId: string;
  status: string;
  version: PageVersionMeta;
  body: PageBody | null;
  webUrl: string | null;
  tinyUrl: string | null;
}

interface PageDto {
  id: string;
  title: string;
  spaceId: string;
  status: string;
  version?: { number: number; createdAt?: string; authorId?: string; message?: string; minorEdit?: boolean };
  body?: { atlas_doc_format?: { value?: string }; storage?: { value?: string } };
  _links?: { webui?: string; tinyui?: string; base?: string };
}

const toMeta = (v: PageDto['version']): PageVersionMeta => ({
  number: Number(v?.number ?? 0),
  createdAt: v?.createdAt ?? new Date(0).toISOString(),
  authorId: v?.authorId ?? null,
  message: v?.message ?? '',
  minorEdit: Boolean(v?.minorEdit),
});

export class ConfluenceClient {
  constructor(
    private readonly http: Http,
    private readonly as: Principal,
  ) {}

  async getPage(pageId: string, opts: { version?: number } = {}): Promise<PageWithBody | null> {
    const page = await this.fetchPage(pageId, 'atlas_doc_format', opts.version);
    if (!page) return null;
    let body = parseAdf(page.body?.atlas_doc_format?.value);
    const base = page._links?.base ?? '';
    if (!body) {
      const storage = (await this.fetchPage(pageId, 'storage', opts.version))?.body?.storage?.value;
      body = storage ? { format: 'storage', value: storage, baseUrl: base } : null;
    }
    return {
      pageId: page.id,
      title: page.title,
      spaceId: page.spaceId,
      status: page.status,
      version: toMeta(page.version),
      body,
      webUrl: page._links?.webui ? base + page._links.webui : null,
      tinyUrl: page._links?.tinyui ? base + page._links.tinyui : null,
    };
  }

  /** All versions newest first, following cursor pagination. */
  async listVersions(pageId: string, max = 500): Promise<PageVersionMeta[]> {
    const out: PageVersionMeta[] = [];
    let next: string | null = path`/wiki/api/v2/pages/${pageId}/versions` + query({ limit: 50, sort: '-modified-date' });
    while (next && out.length < max) {
      const res: { results?: PageDto['version'][]; _links?: { next?: string } } = await this.http.json('confluence', this.as, next);
      for (const v of res.results ?? []) out.push(toMeta(v));
      next = res._links?.next ?? null;
    }
    return out.sort((a, b) => b.number - a.number);
  }

  async getSpaceKey(spaceId: string): Promise<string | null> {
    try {
      const s = await this.http.json<{ key?: string }>('confluence', this.as, path`/wiki/api/v2/spaces/${spaceId}`);
      return s.key ?? null;
    } catch (e) {
      if (e instanceof ApiError && (e.notFound || e.forbidden)) return null;
      throw e;
    }
  }

  /** Whether the calling principal may edit the page ('update' on the page). */
  async canEdit(pageId: string): Promise<boolean> {
    try {
      const res = await this.http.json<{ operations?: Array<{ operation?: string; targetType?: string }> }>('confluence', this.as, path`/wiki/api/v2/pages/${pageId}/operations`);
      return (res.operations ?? []).some((o) => o.operation === 'update' && (o.targetType ?? 'page') === 'page');
    } catch (e) {
      if (e instanceof ApiError && (e.notFound || e.forbidden)) return false;
      throw e;
    }
  }

  async listSpaces(max = 250): Promise<Array<{ id: string; key: string; name: string }>> {
    const out: Array<{ id: string; key: string; name: string }> = [];
    let next: string | null = '/wiki/api/v2/spaces' + query({ limit: 100 });
    while (next && out.length < max) {
      const res: { results?: Array<{ id: string | number; key: string; name: string }>; _links?: { next?: string } } = await this.http.json('confluence', this.as, next);
      for (const sp of res.results ?? []) out.push({ id: String(sp.id), key: sp.key, name: sp.name });
      next = res._links?.next ?? null;
    }
    return out;
  }

  private async fetchPage(pageId: string, format: 'atlas_doc_format' | 'storage', version?: number): Promise<PageDto | null> {
    try {
      return await this.http.json<PageDto>('confluence', this.as, path`/wiki/api/v2/pages/${pageId}` + query({ 'body-format': format, version }));
    } catch (e) {
      if (e instanceof ApiError && (e.notFound || e.forbidden)) return null;
      throw e;
    }
  }
}

function parseAdf(value: string | undefined): PageBody | null {
  if (!value) return null;
  try {
    const node = JSON.parse(value) as AdfNode;
    return node && typeof node === 'object' && node.type === 'doc' ? { format: 'adf', value: node } : null;
  } catch {
    return null;
  }
}
