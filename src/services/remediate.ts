/**
 * Human-in-the-loop remediation. Nothing reaches a customer unless an agent approved that exact
 * exposure, and sending is idempotent:
 *
 * 1. approve: drafted|held|failed -> approved (records who and when; an edited draft is stored).
 * 2. send:    approved -> sending (compare-and-set, so two clicks cannot both send),
 *             then look for an identical comment already on the request (a send that crashed after
 *             posting); post only if there is none; sending -> sent with the comment id.
 * 3. A reconcile job settles sends interrupted between steps (state 'sending' for 5+ minutes).
 *
 * Posts run asUser from the resolver, so the reply carries the approving agent's name (D15).
 */
import { normaliseWhitespace } from '@retract/engine';
import { audit } from '../db/ops';
import { editDraft, getExposure, getRetraction, refreshCounts, setRetractionState, stuckSends, transitionExposure, type Exposure } from '../db/retractions';
import { ApiError } from '../platform/http';
import type { JiraClient, RequestComment } from '../platform/jira';
import { CHANNEL } from '../platform/realtime';
import { jiraApp, settingsOf, type Deps } from './deps';
import { requireAgentFor } from './permissions';

export const MAX_SEND_BATCH = 10;
const DRAFT_MAX = 1500;

export type DecisionOutcome = { ok: true } | { ok: false; reason: 'not_found' | 'invalid_state' | 'needs_draft' | 'bad_draft' };

function cleanDraft(text: string): string | null {
  const t = text.replace(/\r\n/g, '\n').trim();
  return t.length >= 1 && t.length <= DRAFT_MAX ? t : null;
}

export async function approveExposure(d: Deps, jira: JiraClient, actorId: string, id: string, draft?: string): Promise<DecisionOutcome> {
  const e = await getExposure(d.db, id);
  if (!e) return { ok: false, reason: 'not_found' };
  await requireAgentFor(jira, { issueKey: e.issueKey });
  const edited = draft === undefined ? undefined : cleanDraft(draft);
  if (edited === null) return { ok: false, reason: 'bad_draft' };
  if (!edited && !e.draft) return { ok: false, reason: 'needs_draft' };
  const now = d.now();
  const ok = await transitionExposure(d.db, id, ['drafted', 'held', 'failed'], 'approved', { by: actorId, now, ...(edited ? { draft: edited } : {}), error: null });
  if (!ok) return { ok: false, reason: 'invalid_state' };
  await audit(d.db, { at: now, actorId, action: 'exposure.approve', targetType: 'exposure', targetId: id, detail: { tier: e.tier, edited: Boolean(edited) } });
  const r = await getRetraction(d.db, e.retractionId);
  if (r?.state === 'ready') await setRetractionState(d.db, r.id, 'remediating', now);
  return { ok: true };
}

export async function dismissExposure(d: Deps, jira: JiraClient, actorId: string, id: string, reason: string): Promise<DecisionOutcome> {
  const e = await getExposure(d.db, id);
  if (!e) return { ok: false, reason: 'not_found' };
  await requireAgentFor(jira, { issueKey: e.issueKey });
  const now = d.now();
  const ok = await transitionExposure(d.db, id, ['drafted', 'held', 'approved', 'failed'], 'dismissed', { by: actorId, now, dismissReason: reason.trim().slice(0, 500) || 'not specified' });
  if (!ok) return { ok: false, reason: 'invalid_state' };
  await audit(d.db, { at: now, actorId, action: 'exposure.dismiss', targetType: 'exposure', targetId: id, detail: { tier: e.tier } });
  await refreshCounts(d.db, e.retractionId, null, now);
  return { ok: true };
}

export async function editExposureDraft(d: Deps, jira: JiraClient, actorId: string, id: string, draft: string): Promise<DecisionOutcome> {
  const e = await getExposure(d.db, id);
  if (!e) return { ok: false, reason: 'not_found' };
  await requireAgentFor(jira, { issueKey: e.issueKey });
  const text = cleanDraft(draft);
  if (!text) return { ok: false, reason: 'bad_draft' };
  if (!(await editDraft(d.db, id, text, d.now()))) return { ok: false, reason: 'invalid_state' };
  await audit(d.db, { at: d.now(), actorId, action: 'exposure.edit', targetType: 'exposure', targetId: id, detail: null });
  return { ok: true };
}

export type SendOutcome = 'sent' | 'already_sent' | 'not_approved' | 'forbidden' | 'failed' | 'not_found';

const same = (a: string, b: string): boolean => normaliseWhitespace(a).trim() === normaliseWhitespace(b).trim();

/** A comment with our exact text posted after the exposure was last touched. */
function findPosted(comments: readonly RequestComment[], e: Exposure): RequestComment | undefined {
  const since = Date.parse(e.updatedAt) - 60_000;
  return comments.find((c) => same(c.body, e.draft ?? '') && Date.parse(c.createdAt) >= since);
}

export async function sendExposures(d: Deps, jira: JiraClient, actorId: string, ids: readonly string[]): Promise<Array<{ id: string; outcome: SendOutcome; error?: string }>> {
  const settings = await settingsOf(d);
  const results: Array<{ id: string; outcome: SendOutcome; error?: string }> = [];
  const touched = new Set<string>();
  for (const id of ids.slice(0, MAX_SEND_BATCH)) {
    const e = await getExposure(d.db, id);
    if (!e) {
      results.push({ id, outcome: 'not_found' });
      continue;
    }
    if (e.state === 'sent') {
      results.push({ id, outcome: 'already_sent' });
      continue;
    }
    try {
      await requireAgentFor(jira, { issueKey: e.issueKey });
    } catch {
      results.push({ id, outcome: 'forbidden' });
      continue;
    }
    if (e.state !== 'approved' || !e.draft || !(await transitionExposure(d.db, id, ['approved'], 'sending', { now: d.now() }))) {
      results.push({ id, outcome: 'not_approved' });
      continue;
    }
    const sending = (await getExposure(d.db, id))!;
    touched.add(e.retractionId);
    try {
      const existing = findPosted(await jira.allRequestComments(e.issueKey), sending);
      const posted = existing ?? (await jira.postRequestComment(e.issueKey, e.draft, settings.replyVisibility === 'public'));
      await transitionExposure(d.db, id, ['sending'], 'sent', { now: d.now(), sentCommentId: posted.id, error: null });
      await audit(d.db, { at: d.now(), actorId, action: existing ? 'exposure.send.deduplicated' : 'exposure.send', targetType: 'exposure', targetId: id, detail: { commentId: posted.id, visibility: settings.replyVisibility } });
      results.push({ id, outcome: existing ? 'already_sent' : 'sent' });
    } catch (err) {
      const msg = err instanceof ApiError ? `HTTP ${err.status}` : 'send failed';
      await transitionExposure(d.db, id, ['sending'], 'failed', { now: d.now(), error: msg });
      await audit(d.db, { at: d.now(), actorId, action: 'exposure.send.failed', targetType: 'exposure', targetId: id, detail: { error: msg } });
      results.push({ id, outcome: 'failed', error: msg });
    }
  }
  for (const rid of touched) await refreshCounts(d.db, rid, null, d.now());
  const sent = results.filter((r) => r.outcome === 'sent').length;
  if (sent) await d.publish(CHANNEL, { kind: 'send', id: [...touched][0] ?? '', done: sent, total: ids.length, state: 'done' });
  return results;
}

/** Settle sends interrupted between "sending" and "sent" (asApp, read-only check, no posting). */
export async function reconcileSends(d: Deps): Promise<{ settled: number; reopened: number }> {
  const cutoff = new Date(Date.parse(d.now()) - 5 * 60_000).toISOString();
  const jira = jiraApp(d);
  let settled = 0;
  let reopened = 0;
  for (const e of await stuckSends(d.db, cutoff)) {
    const posted = findPosted(await jira.allRequestComments(e.issueKey), e);
    if (posted) {
      await transitionExposure(d.db, e.id, ['sending'], 'sent', { now: d.now(), sentCommentId: posted.id, error: null });
      settled++;
    } else {
      // Not posted: back to approved so the agent can send again. Never re-sent automatically.
      await transitionExposure(d.db, e.id, ['sending'], 'approved', { now: d.now(), error: 'interrupted before posting' });
      reopened++;
    }
    await audit(d.db, { at: d.now(), actorId: 'retract', action: posted ? 'exposure.reconcile.sent' : 'exposure.reconcile.reopened', targetType: 'exposure', targetId: e.id, detail: null });
    await refreshCounts(d.db, e.retractionId, null, d.now());
  }
  return { settled, reopened };
}
