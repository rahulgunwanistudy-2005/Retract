/**
 * Jira and Jira Service Management REST (read 19 Nov 2026):
 *   GET  /rest/servicedeskapi/request/{key}/comment?public=&internal=&start=&limit=   read:servicedesk-request
 *   GET  /rest/api/3/issue/{key}/comment?startAt=&maxResults=   author.accountType           read:jira-work
 *   POST /rest/servicedeskapi/request/{key}/comment  { body, public }                  write:servicedesk-request
 *   GET  /rest/servicedeskapi/request/{key}                                            read:servicedesk-request
 *   GET  /rest/servicedeskapi/servicedesk?start=&limit=                                read:servicedesk-request
 *   GET  /rest/api/3/search/jql?jql=&nextPageToken=&maxResults=&fields=               read:jira-work
 *        (/rest/api/3/search is being removed; the enhanced endpoint pages with nextPageToken)
 *   GET  /rest/api/3/mypermissions?projectKey=&permissions=                           read:jira-work
 * Sources: developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/,
 * .../platform/rest/v3/api-group-issue-search/, .../platform/rest/v3/api-group-permissions/.
 */
import { ApiError, path, query, type Http, type Principal } from './http';

export interface RequestComment {
  id: string;
  body: string;
  public: boolean;
  authorId: string | null;
  createdAt: string;
}

interface CommentDto {
  id: string;
  body?: string;
  public?: boolean;
  author?: { accountId?: string };
  created?: { iso8601?: string; epochMillis?: number };
}

const toComment = (c: CommentDto): RequestComment => ({
  id: String(c.id),
  body: c.body ?? '',
  public: Boolean(c.public),
  authorId: c.author?.accountId ?? null,
  createdAt: c.created?.epochMillis !== undefined ? new Date(c.created.epochMillis).toISOString() : new Date(c.created?.iso8601 ?? 0).toISOString(),
});

export interface IssueRef {
  id: string;
  key: string;
  projectId: string;
  projectKey: string;
  updated: string;
}

export interface ServiceDesk {
  id: string;
  projectId: string;
  projectKey: string;
  projectName: string;
}

export class JiraClient {
  constructor(
    private readonly http: Http,
    private readonly as: Principal,
  ) {}

  /** One page of request comments, oldest first. */
  async requestComments(issueKey: string, opts: { start?: number; limit?: number; publicOnly?: boolean } = {}): Promise<{ comments: RequestComment[]; isLast: boolean; next: number }> {
    const start = opts.start ?? 0;
    const q = query({ start, limit: opts.limit ?? 50, ...(opts.publicOnly ? { public: true, internal: false } : {}) });
    const res = await this.http.json<{ values?: CommentDto[]; isLastPage?: boolean; size?: number }>('jira', this.as, path`/rest/servicedeskapi/request/${issueKey}/comment` + q);
    const comments = (res.values ?? []).map(toComment);
    return { comments, isLast: res.isLastPage ?? comments.length === 0, next: start + comments.length };
  }

  async allRequestComments(issueKey: string, max = 1000): Promise<RequestComment[]> {
    const out: RequestComment[] = [];
    let start = 0;
    for (;;) {
      const page = await this.requestComments(issueKey, { start, limit: 100 });
      out.push(...page.comments);
      if (page.isLast || page.comments.length === 0 || out.length >= max) return out;
      start = page.next;
    }
  }

  /**
   * Account id -> 'atlassian' | 'app' | 'customer' for everyone who commented. The service desk API
   * returns authors without an account type, so this comes from the platform's comment list.
   */
  async commentAuthorTypes(issueKey: string, max = 1000): Promise<Map<string, string>> {
    const types = new Map<string, string>();
    for (let startAt = 0; startAt < max; ) {
      const res = await this.http.json<{ comments?: Array<{ author?: { accountId?: string; accountType?: string } }>; total?: number }>('jira', this.as, path`/rest/api/3/issue/${issueKey}/comment` + query({ startAt, maxResults: 100 }));
      const page = res.comments ?? [];
      for (const { author } of page) if (author?.accountId && author.accountType) types.set(author.accountId, author.accountType);
      startAt += page.length;
      if (page.length === 0 || startAt >= (res.total ?? 0)) break;
    }
    return types;
  }

  async postRequestComment(issueKey: string, body: string, isPublic: boolean): Promise<RequestComment> {
    const res = await this.http.json<CommentDto>('jira', this.as, path`/rest/servicedeskapi/request/${issueKey}/comment`, { method: 'POST', body: { body, public: isPublic } });
    return toComment(res);
  }

  async requestReporter(issueKey: string): Promise<string | null> {
    try {
      const r = await this.http.json<{ reporter?: { accountId?: string } }>('jira', this.as, path`/rest/servicedeskapi/request/${issueKey}`);
      return r.reporter?.accountId ?? null;
    } catch (e) {
      if (e instanceof ApiError && (e.notFound || e.forbidden)) return null;
      throw e;
    }
  }

  async serviceDesks(): Promise<ServiceDesk[]> {
    const out: ServiceDesk[] = [];
    let start = 0;
    for (;;) {
      const res = await this.http.json<{ values?: Array<{ id: string; projectId: string; projectKey: string; projectName: string }>; isLastPage?: boolean }>(
        'jira',
        this.as,
        '/rest/servicedeskapi/servicedesk' + query({ start, limit: 50 }),
      );
      const values = res.values ?? [];
      out.push(...values.map((v) => ({ id: String(v.id), projectId: String(v.projectId), projectKey: v.projectKey, projectName: v.projectName })));
      if (res.isLastPage !== false || values.length === 0) return out;
      start += values.length;
    }
  }

  /** Enhanced JQL search, one page. */
  async search(jql: string, nextPageToken: string | null, maxResults = 50): Promise<{ issues: IssueRef[]; nextPageToken: string | null }> {
    const res = await this.http.json<{ issues?: Array<{ id: string; key: string; fields?: { project?: { id?: string; key?: string }; updated?: string } }>; nextPageToken?: string; isLast?: boolean }>(
      'jira',
      this.as,
      '/rest/api/3/search/jql' + query({ jql, maxResults, fields: 'project,updated', nextPageToken }),
    );
    const issues = (res.issues ?? []).map((i) => ({
      id: String(i.id),
      key: i.key,
      projectId: String(i.fields?.project?.id ?? ''),
      projectKey: i.fields?.project?.key ?? '',
      updated: i.fields?.updated ? new Date(i.fields.updated).toISOString() : new Date(0).toISOString(),
    }));
    return { issues, nextPageToken: res.isLast === false || (res.isLast === undefined && res.nextPageToken) ? res.nextPageToken ?? null : null };
  }

  /** Which of `keys` the calling principal holds, globally or in a project. */
  async myPermissions(keys: readonly string[], scope: { projectKey?: string; issueKey?: string } = {}): Promise<Record<string, boolean>> {
    const res = await this.http.json<{ permissions?: Record<string, { havePermission?: boolean }> }>(
      'jira',
      this.as,
      '/rest/api/3/mypermissions' + query({ permissions: keys.join(','), projectKey: scope.projectKey, issueKey: scope.issueKey }),
    );
    return Object.fromEntries(keys.map((k) => [k, Boolean(res.permissions?.[k]?.havePermission)]));
  }
}
