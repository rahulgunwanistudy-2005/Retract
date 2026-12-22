/**
 * JSM comments -> searchable index. Runs asApp, only for opted-in projects.
 *
 * Privacy: the body is read, indexed (links, values, term counts) and discarded. Only comments
 * written on the organisation's behalf (agents, apps, automation) are indexed, because only they can
 * be exposures; customer-written comments are not stored in any form. For indexed comments, only
 * +-240-char windows around values (or the opening window) are kept as evidence.
 */
import { classifyAuthor, evidenceSnippets, indexComment, isToldByUs, type AuthorKind, type ValueOptions } from '@retract/engine';
import { commentIdsForIssue, commentsOlderThan, indexCommentRow, insertNewComments, rebuildStats, removeComment, type CommentIndexRow, type IndexOutcome } from '../db/comments';
import { audit, createJob, getJob, updateJob } from '../db/ops';
import { clearSettledEvidence } from '../db/retractions';
import type { RequestComment } from '../platform/jira';
import { CHANNEL } from '../platform/realtime';
import { valueOptions } from '../platform/settings';
import { jiraApp, safeError, settingsOf, type Deps } from './deps';

export interface IssueInfo {
  issueId: string;
  issueKey: string;
  projectId: string;
}

/**
 * Who wrote a comment, from the account type and the request's reporter. A licensed (`atlassian`) account that is not
 * the reporter is treated as an agent; the reporter and portal-only (`customer`) accounts are
 * customers (D16, D23).
 */
export function authorKindOf(c: RequestComment, reporterId: string | null, types: ReadonlyMap<string, string>): AuthorKind {
  const accountType = (c.authorId && types.get(c.authorId)) ?? null;
  return classifyAuthor({
    accountType,
    isServiceDeskAgent: accountType === 'atlassian' && c.authorId !== null && c.authorId !== reporterId,
    isReporterOrParticipant: c.authorId !== null && c.authorId === reporterId,
  });
}

export function toIndexRow(issue: IssueInfo, c: RequestComment, authorKind: AuthorKind, values: ValueOptions): CommentIndexRow {
  const ic = indexComment(c.body, values);
  // Windows around each value; a comment with no values keeps only its opening window.
  const spans = ic.values.length ? ic.values.map((v) => ({ start: v.start, end: v.end })) : [{ start: 0, end: 0 }];
  const snippets = evidenceSnippets(ic.text, spans);
  return {
    commentId: c.id,
    issueId: issue.issueId,
    issueKey: issue.issueKey,
    projectId: issue.projectId,
    createdAt: c.createdAt,
    authorId: c.authorId,
    authorKind,
    isPublic: c.public,
    snippets,
    bodyHash: ic.bodyHash,
    links: ic.links.filter((l) => l.pageId).map((l) => ({ pageId: l.pageId!, kind: l.kind })),
    values: ic.values.map((v) => ({ key: v.key, kind: v.kind, raw: v.raw, offset: v.start })),
    terms: ic.terms,
    termCount: ic.termCount,
  };
}

export interface IndexIssueResult {
  indexed: number;
  unchanged: number;
  removed: number;
}

/** Re-read every comment on one request; add, update, and drop deleted ones. */
export async function indexIssue(d: Deps, issue: IssueInfo, values?: ValueOptions): Promise<IndexIssueResult> {
  const opts = values ?? valueOptions(await settingsOf(d));
  const jira = jiraApp(d);
  const [comments, reporterId, types] = await Promise.all([jira.allRequestComments(issue.issueKey), jira.requestReporter(issue.issueKey), jira.commentAuthorTypes(issue.issueKey)]);
  const now = d.now();
  const result: IndexIssueResult = { indexed: 0, unchanged: 0, removed: 0 };
  const existing = new Set(await commentIdsForIssue(d.db, issue.issueId));
  // Only comments told on the organisation's behalf are indexed; customer text is never stored.
  const ours = comments.map((c) => ({ c, kind: authorKindOf(c, reporterId, types) })).filter((x) => isToldByUs(x.kind));
  const fresh: CommentIndexRow[] = [];
  for (const { c, kind } of ours) {
    const row = toIndexRow(issue, c, kind, opts);
    if (!existing.has(c.id)) {
      fresh.push(row);
      continue;
    }
    const outcome: IndexOutcome = await indexCommentRow(d.db, row, now);
    if (outcome === 'unchanged') result.unchanged++;
    else result.indexed++;
  }
  result.indexed += await insertNewComments(d.db, fresh, now);
  const keep = new Set(ours.map(({ c }) => c.id));
  for (const id of existing) {
    if (!keep.has(id)) {
      await removeComment(d.db, id);
      result.removed++;
    }
  }
  return result;
}

// ---------------------------------------------------------------------------------------------
// Backfill: page through opted-in projects with the enhanced JQL search, one page per invocation,
// cursor stored in the job row so a crash resumes where it stopped.

export interface BackfillCursor {
  nextPageToken: string | null;
  jql: string;
}

export const ISSUES_PER_STEP = 25;

export function backfillJql(projectKeys: readonly string[], retentionDays: number): string {
  const keys = projectKeys.map((k) => `"${k}"`).join(', ');
  return `project in (${keys}) AND updated >= -${retentionDays}d ORDER BY created ASC`;
}

export async function startBackfill(d: Deps, actorId: string): Promise<string | null> {
  const s = await settingsOf(d);
  if (!s.projectKeys.length) return null;
  const id = await createJob(d.db, 'backfill', `projects:${s.projectKeys.join(',')}`.slice(0, 255), d.now());
  await updateJob(d.db, id, { cursor: { nextPageToken: null, jql: backfillJql(s.projectKeys, s.retentionDays) } satisfies BackfillCursor, now: d.now() });
  await audit(d.db, { at: d.now(), actorId, action: 'backfill.start', targetType: 'job', targetId: id, detail: { projects: s.projectKeys.length } });
  await d.enqueue([{ type: 'backfill', jobId: id }]);
  return id;
}

/** Process one page. Returns true when the job has more work and was re-queued. */
export async function backfillStep(d: Deps, jobId: string): Promise<boolean> {
  const job = await getJob<BackfillCursor>(d.db, jobId);
  if (!job || !job.cursor || job.state === 'done' || job.state === 'cancelled' || job.state === 'failed') return false;
  const values = valueOptions(await settingsOf(d));
  try {
    const page = await jiraApp(d).search(job.cursor.jql, job.cursor.nextPageToken, ISSUES_PER_STEP);
    for (const issue of page.issues) await indexIssue(d, { issueId: issue.id, issueKey: issue.key, projectId: issue.projectId }, values);
    const done = job.done + page.issues.length;
    const more = page.nextPageToken !== null && page.issues.length > 0;
    await updateJob(d.db, jobId, { state: more ? 'running' : 'done', cursor: { ...job.cursor, nextPageToken: page.nextPageToken }, done, now: d.now() });
    await d.publish(CHANNEL, { kind: 'backfill', id: jobId, done, total: null, state: more ? 'running' : 'done' });
    if (more) await d.enqueue([{ type: 'backfill', jobId }]);
    return more;
  } catch (e) {
    await updateJob(d.db, jobId, { state: 'failed', error: safeError(e), now: d.now() });
    await d.publish(CHANNEL, { kind: 'backfill', id: jobId, done: job.done, total: null, state: 'failed' });
    return false;
  }
}

// ---------------------------------------------------------------------------------------------
// Retention: drop indexed comments older than the configured window, in bounded batches.

export async function purgeExpired(d: Deps, batch = 500): Promise<number> {
  const s = await settingsOf(d);
  const cutoff = new Date(Date.parse(d.now()) - s.retentionDays * 86_400_000).toISOString();
  const ids = await commentsOlderThan(d.db, cutoff, batch);
  for (const id of ids) await removeComment(d.db, id);
  if (ids.length === batch) await d.enqueue([{ type: 'retention' }]);
  else {
    // Settled exposures drop their quoted evidence on the same schedule as the index.
    await clearSettledEvidence(d.db, cutoff);
    // Recount BM25 statistics so drift from interrupted writes cannot build up.
    await rebuildStats(d.db);
  }
  return ids.length;
}
