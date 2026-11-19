/**
 * Posts the demo scenario to a real site through public REST APIs, in the order the offline eval
 * lays it out (`buildTimeline`): all articles, the replies from before the mistake, the later
 * article versions (the Refunds mistake and a genuine Support hours policy change), then the replies
 * from the wrong window. The correction itself is left to the person running the demo.
 *
 * Endpoints (read 19 Nov 2026, docs/PLATFORM.md):
 *   GET  /wiki/api/v2/spaces                      find the space id for a key
 *   POST /wiki/api/v2/pages                       { spaceId, status, title, body: { representation, value } }
 *   PUT  /wiki/api/v2/pages/{id}                  { id, status, title, body, version: { number, message } }
 *   POST /rest/servicedeskapi/request             { serviceDeskId, requestTypeId, requestFieldValues, raiseOnBehalfOf }
 *   POST /rest/servicedeskapi/request/{key}/comment { body, public }
 *
 * Every step is recorded in a state object so an interrupted run resumes without duplicating.
 */
import { ARTICLES, COMMENTS, NAMES, renderComment, type AdfLike, type ArticleUrls, type SeedArticle, type SeedComment } from './scenario';
import { path, type Http } from '../src/platform/http';

export interface SeedConfig {
  /** e.g. https://example.atlassian.net */
  site: string;
  spaceKey: string;
  serviceDeskId: string;
  requestTypeId: string;
  /** Email for the customer who raises request n; must be allowed to raise requests on the desk. */
  customerEmail: (n: number) => string;
  /** Help center portal id, for help-center article links. Without it those links use the page URL. */
  portalId?: string;
}

export interface SeedState {
  spaceId?: string;
  pages: Partial<Record<SeedArticle['key'], { id: string; version: number; url: string; tiny: string }>>;
  /** Scenario comment id -> request key. */
  requests: Record<string, string>;
  /** Scenario comment ids already posted as comments. */
  posted: string[];
}

export const emptyState = (): SeedState => ({ pages: {}, requests: {}, posted: [] });

export interface SeedHooks {
  save: (s: SeedState) => Promise<void> | void;
  log: (line: string) => void;
  /** Pause between phases so version and comment timestamps never tie. */
  pause: () => Promise<void>;
}

interface PageDto {
  id: string;
  version?: { number?: number };
  _links?: { base?: string; webui?: string; tinyui?: string };
}

/** A pasted URL is what a JSM comment body can carry; smart links become their URL. */
export function plainText(n: AdfLike): string {
  if (n.type === 'text') return n.text ?? '';
  if (n.type === 'inlineCard') return String(n.attrs?.['url'] ?? '');
  return (n.content ?? []).map(plainText).join(n.type === 'doc' ? '\n' : '');
}

function summaryFor(c: SeedComment): string {
  if (/refund/i.test(c.body) || c.labels.refunds) return 'Question about a refund';
  if (/plan|user|seat/i.test(c.body) || c.labels.planUsers) return 'Question about plan limits';
  return 'Question for support';
}

export async function seedSite(http: Http, cfg: SeedConfig, state: SeedState, hooks: SeedHooks): Promise<SeedState> {
  const s = state;
  const save = async () => hooks.save(s);

  if (!s.spaceId) {
    let next: string | null = '/wiki/api/v2/spaces?limit=250';
    while (next && !s.spaceId) {
      const res: { results?: Array<{ id: string | number; key: string }>; _links?: { next?: string } } = await http.json('confluence', 'user', next);
      const found = res.results?.find((x) => x.key === cfg.spaceKey);
      if (found) s.spaceId = String(found.id);
      next = res._links?.next ?? null;
    }
    if (!s.spaceId) throw new Error(`Space ${cfg.spaceKey} not found or not visible to this account`);
    await save();
  }

  // 1. Every article at its first version.
  for (const a of ARTICLES) {
    if (s.pages[a.key]) continue;
    const page = await http.json<PageDto>('confluence', 'user', '/wiki/api/v2/pages', {
      method: 'POST',
      body: { spaceId: s.spaceId, status: 'current', title: a.title, body: { representation: 'storage', value: a.versions[0] } },
    });
    const base = page._links?.base ?? `${cfg.site}/wiki`;
    s.pages[a.key] = { id: page.id, version: page.version?.number ?? 1, url: base + (page._links?.webui ?? ''), tiny: base + (page._links?.tinyui ?? '') };
    hooks.log(`created page ${a.title}`);
    await save();
  }
  await hooks.pause();

  const urls = (key: 'refunds' | 'plans'): ArticleUrls => {
    const p = s.pages[key]!;
    return { url: p.url, tiny: p.tiny || p.url, help: cfg.portalId ? `${cfg.site}/servicedesk/customer/portal/${cfg.portalId}/article/${p.id}` : p.url };
  };

  const post = async (phase: SeedComment['phase']) => {
    for (const [i, c] of COMMENTS.entries()) {
      if (c.phase !== phase || s.posted.includes(c.id)) continue;
      const text = plainText(renderComment(c.body, { refunds: urls('refunds'), plans: urls('plans'), name: NAMES[i % NAMES.length]! }));
      let key = s.requests[c.id];
      if (!key) {
        const req = await http.json<{ issueKey: string }>('jira', 'user', '/rest/servicedeskapi/request', {
          method: 'POST',
          body: {
            serviceDeskId: cfg.serviceDeskId,
            requestTypeId: cfg.requestTypeId,
            raiseOnBehalfOf: cfg.customerEmail(i + 1),
            // A customer's words belong to the customer: they are the request, not a reply.
            requestFieldValues: { summary: summaryFor(c), description: c.author === 'customer' ? text : 'Could you help me with this, please?' },
          },
        });
        key = req.issueKey;
        s.requests[c.id] = key;
        await save();
      }
      if (c.author === 'agent') {
        await http.json('jira', 'user', path`/rest/servicedeskapi/request/${key}/comment`, { method: 'POST', body: { body: text, public: c.public } });
      }
      s.posted.push(c.id);
      hooks.log(`${key}: ${c.author === 'agent' ? (c.public ? 'reply' : 'internal note') : 'customer request'} (${c.id})`);
      await save();
    }
  };

  // 2. Replies from before the mistake.
  await post('before');
  await hooks.pause();

  // 3. Later article versions: the Refunds mistake and the Support hours policy change.
  for (const a of ARTICLES) {
    for (let v = 2; v <= a.versions.length; v++) {
      const p = s.pages[a.key]!;
      if (p.version >= v) continue;
      await http.json('confluence', 'user', path`/wiki/api/v2/pages/${p.id}`, {
        method: 'PUT',
        body: { id: p.id, status: 'current', title: a.title, body: { representation: 'storage', value: a.versions[v - 1] }, version: { number: v, message: '' } },
      });
      p.version = v;
      hooks.log(`updated page ${a.title} to version ${v}`);
      await save();
    }
  }
  await hooks.pause();

  // 4. Replies from the wrong window.
  await post('wrong');
  return s;
}
