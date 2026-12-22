/**
 * Posts the demo scenario to a real site through public REST APIs, in the order the offline eval
 * lays it out (`buildTimeline`): all articles, the replies from before the mistake, the later
 * article versions (the Refunds mistake and a genuine Support hours policy change), then the replies
 * from the wrong window. The correction itself is left to the person running the demo.
 *
 * With no space or service desk named, it first creates its own: a knowledge base space and a
 * customer support project, so nothing existing on the site is touched.
 *
 * Endpoints (read 19 Nov and 22 Dec 2026, docs/PLATFORM.md):
 *   GET  /wiki/api/v2/spaces                      find the space id for a key
 *   POST /wiki/rest/api/space                     { key, name }
 *   POST /rest/api/3/project                      { key, name, leadAccountId, projectTypeKey, projectTemplateKey, assigneeType }
 *   POST /rest/servicedeskapi/customer            { displayName, email }
 *   POST /rest/servicedeskapi/servicedesk/{id}/customer { accountIds }
 *   POST /wiki/api/v2/pages                       { spaceId, status, title, body: { representation, value } }
 *   PUT  /wiki/api/v2/pages/{id}                  { id, status, title, body, version: { number, message } }
 *   POST /rest/servicedeskapi/request             { serviceDeskId, requestTypeId, requestFieldValues, raiseOnBehalfOf: accountId }
 *   POST /rest/servicedeskapi/request/{key}/comment { body, public }
 *
 * Every step is recorded in a state object so an interrupted run resumes without duplicating.
 */
import { ARTICLES, COMMENTS, CUSTOMERS, NAMES, renderComment, type AdfLike, type ArticleUrls, type SeedArticle, type SeedComment } from './scenario';
import { path, type Http } from '../src/platform/http';

export interface SeedConfig {
  /** The space and project to create, when the defaults below are already taken on the site. */
  newSpace?: { key: string; name: string };
  newProject?: { key: string; name: string };
  /** e.g. https://example.atlassian.net */
  site: string;
  /** An existing space. Omitted: a new "Help Center" space is created. */
  spaceKey?: string;
  /** An existing desk and request type (Summary and Description only). Omitted: a new project is created. */
  serviceDeskId?: string;
  requestTypeId?: string;
  /** Address for demo customer n (1 to 10). The default setup uses example.com, which receives no mail. */
  customerEmail: (n: number) => string;
  /** Help center portal id, for help-center article links. Without it those links use the page URL. */
  portalId?: string;
}

/** What the seeder creates when the config names nothing. */
export const NEW_SPACE = { key: 'HELPKB', name: 'Help Center' };
export const NEW_PROJECT = { key: 'HELP', name: 'Customer Support' };

export interface SeedState {
  spaceId?: string;
  desk?: { id: string; requestTypeId: string; portalId?: string; projectKey?: string };
  /** Demo customer number -> account id. */
  customers?: Record<string, string>;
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
  /** Wait between replies sent while the article is wrong, so they spread over the window. */
  between?: () => Promise<void>;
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

const REFUND_QUESTIONS = [
  ['Can I still get a refund?', 'I bought the annual plan recently and it is not the right fit for us. Am I still in time to get my money back?'],
  ['Refund for last month\'s purchase', 'We ended up choosing a different tool. How long do I have to ask for a refund?'],
  ['How do refunds work?', 'Before I commit to a year, I would like to know how long I have to change my mind.'],
  ['Refund request', 'I ordered the wrong plan. Can you refund it, and by when do I need to decide?'],
] as const;
const PLAN_QUESTIONS = [
  ['How many people can we add?', 'We are on Standard and hiring. How many users does the plan cover?'],
  ['User limit on Standard', 'Can you confirm the user limit before we invite the rest of the team?'],
] as const;

/** What the customer asked. Their own words go in the request; agent replies are comments. */
function questionFor(c: SeedComment, i: number): readonly [summary: string, description: string] {
  if (/refund|money back|purchase/i.test(c.body) || c.labels.refunds) return REFUND_QUESTIONS[i % REFUND_QUESTIONS.length]!;
  if (/plan|users|seat/i.test(c.body) || c.labels.planUsers) return PLAN_QUESTIONS[i % PLAN_QUESTIONS.length]!;
  return ['Question for support', 'Could you help me with this, please?'];
}

interface DeskDto {
  id: string | number;
  projectId: string | number;
}
interface RequestTypeDto {
  id: string | number;
  name: string;
  portalId?: string | number;
}

/** Create a customer support project and find a request type that needs only Summary and Description. */
async function createDesk(http: Http, named: { key: string; name: string }, hooks: SeedHooks): Promise<NonNullable<SeedState['desk']>> {
  const me = await http.json<{ accountId: string }>('jira', 'user', '/rest/api/3/myself');
  const project = await http.json<{ id: string | number; key: string }>('jira', 'user', '/rest/api/3/project', {
    method: 'POST',
    body: {
      ...named,
      leadAccountId: me.accountId,
      projectTypeKey: 'service_desk',
      projectTemplateKey: 'com.atlassian.servicedesk:simplified-external-service-desk',
      assigneeType: 'UNASSIGNED',
    },
  });
  hooks.log(`created project ${named.name} (${project.key})`);
  return findDesk(http, String(project.id), project.key, hooks);
}

async function findDesk(http: Http, projectId: string, projectKey: string, hooks: SeedHooks): Promise<NonNullable<SeedState['desk']>> {
  // The desk and its request types are set up shortly after the project call returns.
  for (let attempt = 0; attempt < 15; attempt++) {
    for (let start = 0, last = false; !last; start += 50) {
      const page = await http.json<{ values?: DeskDto[]; isLastPage?: boolean }>('jira', 'user', `/rest/servicedeskapi/servicedesk?start=${start}&limit=50`);
      const desk = page.values?.find((x) => String(x.projectId) === projectId);
      if (desk) {
        const types = await http.json<{ values?: RequestTypeDto[] }>('jira', 'user', path`/rest/servicedeskapi/servicedesk/${String(desk.id)}/requesttype` + '?limit=50');
        const ordered = [...(types.values ?? [])].sort((a, b) => Number(/question|support/i.test(b.name)) - Number(/question|support/i.test(a.name)));
        for (const t of ordered) {
          const f = await http.json<{ requestTypeFields?: Array<{ fieldId: string; required: boolean }>; canRaiseOnBehalfOf?: boolean }>('jira', 'user', path`/rest/servicedeskapi/servicedesk/${String(desk.id)}/requesttype/${String(t.id)}/field`);
          const fields = f.requestTypeFields ?? [];
          const simple = ['summary', 'description'].every((id) => fields.some((x) => x.fieldId === id)) && fields.every((x) => !x.required || x.fieldId === 'summary' || x.fieldId === 'description');
          if (simple) return { id: String(desk.id), requestTypeId: String(t.id), portalId: String(t.portalId ?? desk.id), projectKey };
        }
      }
      last = page.isLastPage !== false;
    }
    await hooks.pause();
  }
  throw new Error(`Project ${projectKey} has no request type with only Summary and Description`);
}

export async function seedSite(http: Http, cfg: SeedConfig, state: SeedState, hooks: SeedHooks): Promise<SeedState> {
  const s = state;
  const save = async () => hooks.save(s);

  if (!s.spaceId && !cfg.spaceKey) {
    const space = cfg.newSpace ?? NEW_SPACE;
    const made = await http.json<{ id: string | number }>('confluence', 'user', '/wiki/rest/api/space', { method: 'POST', body: space });
    s.spaceId = String(made.id);
    hooks.log(`created space ${space.name} (${space.key})`);
    await save();
  }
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

  if (!s.desk) {
    s.desk =
      cfg.serviceDeskId && cfg.requestTypeId
        ? { id: cfg.serviceDeskId, requestTypeId: cfg.requestTypeId, ...(cfg.portalId ? { portalId: cfg.portalId } : {}) }
        : await createDesk(http, cfg.newProject ?? NEW_PROJECT, hooks);
    await save();
  }
  const desk = s.desk;

  const customers = (s.customers ??= {});
  for (const [i, name] of CUSTOMERS.entries()) {
    const n = String(i + 1);
    if (customers[n]) continue;
    const made = await http.json<{ accountId: string }>('jira', 'user', '/rest/servicedeskapi/customer', { method: 'POST', body: { displayName: name, email: cfg.customerEmail(i + 1) } });
    await http.json('jira', 'user', path`/rest/servicedeskapi/servicedesk/${desk.id}/customer`, { method: 'POST', body: { accountIds: [made.accountId] } });
    customers[n] = made.accountId;
    hooks.log(`added customer ${name}`);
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
    return { url: p.url, tiny: p.tiny || p.url, help: desk.portalId ? `${cfg.site}/servicedesk/customer/portal/${desk.portalId}/article/${p.id}` : p.url };
  };

  const post = async (phase: SeedComment['phase']) => {
    for (const [i, c] of COMMENTS.entries()) {
      if (c.phase !== phase || s.posted.includes(c.id)) continue;
      const text = plainText(renderComment(c.body, { refunds: urls('refunds'), plans: urls('plans'), name: NAMES[i % NAMES.length]! }));
      let key = s.requests[c.id];
      if (!key) {
        const [summary, description] = questionFor(c, i);
        const req = await http.json<{ issueKey: string }>('jira', 'user', '/rest/servicedeskapi/request', {
          method: 'POST',
          body: {
            serviceDeskId: desk.id,
            requestTypeId: desk.requestTypeId,
            raiseOnBehalfOf: customers[String((i % CUSTOMERS.length) + 1)]!,
            // A customer's words belong to the customer: they are the request, not a reply.
            requestFieldValues: { summary, description: c.author === 'customer' ? text : description },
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
      if (phase === 'wrong') await hooks.between?.();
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
