/**
 * What the UI resolvers and Rovo actions do, independent of Forge. Each function takes the caller
 * (account id plus asUser clients) and checks permissions itself before reading or writing.
 * Everything returned is plain JSON.
 */
import { listClaimsForPage, getClaim, type ClaimChange } from '../db/claims';
import { indexSummary } from '../db/comments';
import { auditCsv, latestJob, listAudit } from '../db/ops';
import { getPage, getPagesByIds, type KbPage } from '../db/pages';
import { getExposure, getRetraction, listExposures, listExposuresForIssue, listRetractions, type Exposure, type Retraction } from '../db/retractions';
import type { ConfluenceClient } from '../platform/confluence';
import type { JiraClient } from '../platform/jira';
import { loadSettings, saveSettings, SettingsSchema, type Settings } from '../platform/settings';
import { checkClaim, CHECK_TEXT_MAX, type CheckResult } from './check';
import { startBackfill } from './comments';
import type { Deps } from './deps';
import { Forbidden, canViewPage, isAgentFor, isJiraAdmin, requireAdmin, requireAgentFor, requireAnyAgent } from './permissions';
import { approveExposure, dismissExposure, editExposureDraft, sendExposures, type DecisionOutcome, type SendOutcome } from './remediate';
import { classifyChange, type ClassifyOutcome } from './retractions';

export interface Caller {
  accountId: string;
  jira: JiraClient;
  confluence: ConfluenceClient;
}

// ---------------------------------------------------------------------------------------------
// DTOs

export interface RetractionSummary {
  id: string;
  state: Retraction['state'];
  counts: Retraction['counts'];
  page: { id: string; title: string; url: string | null };
  subject: string;
  attribute: string;
  oldValue: string | null;
  newValue: string | null;
  wrongSinceVersion: number;
  wrongSinceAt: string;
  correctedAt: string;
  createdAt: string;
}

export interface ExposureView {
  id: string;
  issueKey: string;
  toldAt: string;
  tier: Exposure['tier'];
  score: number;
  reasons: string[];
  isPublic: boolean;
  linksPage: boolean;
  evidence: Array<{ text: string; offset: number }>;
  state: Exposure['state'];
  draft: string | null;
  draftSource: Exposure['draftSource'];
  decidedBy: string | null;
  decidedAt: string | null;
  dismissReason: string | null;
  sentCommentId: string | null;
  error: string | null;
}

function summarise(r: Retraction, claim: ClaimChange | null, page: KbPage | null): RetractionSummary {
  return {
    id: r.id,
    state: r.state,
    counts: r.counts,
    page: { id: r.pageId, title: page?.title ?? 'Knowledge base article', url: page?.webUrl ?? null },
    subject: claim?.subject ?? '',
    attribute: claim?.attribute ?? '',
    oldValue: claim?.oldValueRaw ?? null,
    newValue: claim?.newValueRaw ?? null,
    wrongSinceVersion: r.wrongSinceVersion,
    wrongSinceAt: r.wrongSinceAt,
    correctedAt: r.correctedAt,
    createdAt: r.createdAt,
  };
}

function view(e: Exposure): ExposureView {
  return {
    id: e.id,
    issueKey: e.issueKey,
    toldAt: e.toldAt,
    tier: e.tier,
    score: Math.round(e.score * 100) / 100,
    reasons: e.reasons,
    isPublic: e.features.is_public,
    linksPage: e.features.links_page,
    evidence: e.evidence?.snippets ?? [],
    state: e.state,
    draft: e.draft,
    draftSource: e.draftSource,
    decidedBy: e.decidedBy,
    decidedAt: e.decidedAt,
    dismissReason: e.dismissReason,
    sentCommentId: e.sentCommentId,
    error: e.error,
  };
}

const projectOf = (issueKey: string): string => issueKey.replace(/-\d+$/, '');

/** Keep exposures on projects the caller is an agent for (checked once per project). */
async function visibleTo(c: Caller, exposures: readonly Exposure[]): Promise<Exposure[]> {
  const allowed = new Map<string, boolean>();
  for (const key of new Set(exposures.map((e) => projectOf(e.issueKey)))) allowed.set(key, await isAgentFor(c.jira, { projectKey: key }));
  return exposures.filter((e) => allowed.get(projectOf(e.issueKey)));
}

async function summariesFor(d: Deps, rs: readonly Retraction[]): Promise<RetractionSummary[]> {
  const pages = new Map((await getPagesByIds(d.db, [...new Set(rs.map((r) => r.pageId))])).map((p) => [p.pageId, p]));
  const out: RetractionSummary[] = [];
  for (const r of rs) out.push(summarise(r, await getClaim(d.db, r.claimChangeId), pages.get(r.pageId) ?? null));
  return out;
}

// ---------------------------------------------------------------------------------------------
// Jira global page

export async function overview(d: Deps, c: Caller) {
  await requireAnyAgent(c.jira);
  const settings = await loadSettings(d.kv);
  const [retractions, index, backfill, admin] = await Promise.all([listRetractions(d.db, { limit: 100 }), indexSummary(d.db), latestJob(d.db, 'backfill'), isJiraAdmin(c.jira)]);
  return {
    isAdmin: admin,
    configured: settings.spaceIds.length > 0 && settings.projectKeys.length > 0,
    index,
    backfill: backfill ? { id: backfill.id, state: backfill.state, done: backfill.done, updatedAt: backfill.updatedAt, error: backfill.error } : null,
    retractions: await summariesFor(d, retractions),
  };
}

export async function retractionDetail(d: Deps, c: Caller, retractionId: string) {
  await requireAnyAgent(c.jira);
  const r = await getRetraction(d.db, retractionId);
  if (!r) return null;
  const [claim, page] = await Promise.all([getClaim(d.db, r.claimChangeId), getPage(d.db, r.pageId)]);
  const canView = await canViewPage(c.confluence, r.pageId);
  // Version history for the Wrong Window ribbon, read as the user so restrictions apply.
  const versions = canView ? (await c.confluence.listVersions(r.pageId, 200)).map((v) => ({ number: v.number, createdAt: v.createdAt, authorId: v.authorId, minorEdit: v.minorEdit })) : [];
  const exposures = await visibleTo(c, await listExposures(d.db, retractionId, { limit: 2000 }));
  return {
    retraction: summarise(r, claim, page),
    claim: canView && claim ? { oldSentence: claim.oldSentence, newSentence: claim.newSentence, fromVersion: claim.fromVersion, toVersion: claim.toVersion, classifiedBy: claim.classifiedBy, classifiedAt: claim.classifiedAt } : null,
    pageVisible: canView,
    versions,
    exposures: exposures.map(view),
  };
}

// ---------------------------------------------------------------------------------------------
// Confluence byline: claims on this page for the editor

/**
 * The byline may open before the publish event has been handled, or on an article last edited before
 * Retract was set up. When the stored copy is behind, queue the page and say so; `polling` calls
 * only look, so one opening queues one job.
 */
export async function pageClaims(d: Deps, c: Caller, pageId: string, polling = false) {
  const live = await c.confluence.getPage(pageId);
  if (!live) throw new Forbidden('view this page');
  const [claims, canEdit, page, settings] = await Promise.all([listClaimsForPage(d.db, pageId), c.confluence.canEdit(pageId), getPage(d.db, pageId), loadSettings(d.kv)]);
  const monitored = settings.spaceIds.includes(live.spaceId);
  const reading = monitored && (page?.lastIngestedVersion ?? 0) < live.version.number;
  if (reading && !polling) await d.enqueue([{ type: 'ingest', pageId }]);
  const retractions = await listRetractions(d.db, { pageIds: [pageId], limit: 50 });
  return {
    monitored,
    reading,
    canEdit,
    claims: claims.map((x) => ({
      id: x.id,
      status: x.status,
      fromVersion: x.fromVersion,
      toVersion: x.toVersion,
      subject: x.subject,
      attribute: x.attribute,
      oldSentence: x.oldSentence,
      newSentence: x.newSentence,
      oldValue: x.oldValueRaw,
      newValue: x.newValueRaw,
      suggestion: x.suggestion,
      suggestionReason: x.suggestionReason,
      suggestionSignals: x.suggestionSignals,
      wrongSince: x.wrongSince ? { version: x.wrongSince.version, at: x.wrongSince.at } : null,
      extractor: x.extractor,
      classifiedBy: x.classifiedBy,
      retractionId: retractions.find((r) => r.claimChangeId === x.id)?.id ?? null,
    })),
  };
}

export async function classify(d: Deps, c: Caller, claimId: string, decision: 'correction' | 'change' | 'ignored', wrongSinceVersion?: number): Promise<ClassifyOutcome> {
  const claim = await getClaim(d.db, claimId);
  if (!claim) return { ok: false, reason: 'not_found' };
  if (!(await c.confluence.canEdit(claim.pageId))) throw new Forbidden('edit this page');
  return classifyChange(d, c.accountId, claimId, decision, wrongSinceVersion);
}

// ---------------------------------------------------------------------------------------------
// Jira issue panel and review actions

export async function issueExposures(d: Deps, c: Caller, issueKey: string) {
  await requireAgentFor(c.jira, { issueKey });
  const exposures = await listExposuresForIssue(d.db, issueKey);
  const rs = (await Promise.all([...new Set(exposures.map((e) => e.retractionId))].map((id) => getRetraction(d.db, id)))).filter((r): r is Retraction => r !== null);
  const summaries = new Map((await summariesFor(d, rs)).map((s) => [s.id, s]));
  return exposures.map((e) => ({ ...view(e), retraction: summaries.get(e.retractionId) ?? null }));
}

export const approve = (d: Deps, c: Caller, id: string, draft?: string): Promise<DecisionOutcome> => approveExposure(d, c.jira, c.accountId, id, draft);
export const dismiss = (d: Deps, c: Caller, id: string, reason: string): Promise<DecisionOutcome> => dismissExposure(d, c.jira, c.accountId, id, reason);
export const editDraftText = (d: Deps, c: Caller, id: string, draft: string): Promise<DecisionOutcome> => editExposureDraft(d, c.jira, c.accountId, id, draft);
export const send = (d: Deps, c: Caller, ids: readonly string[]): Promise<Array<{ id: string; outcome: SendOutcome; error?: string }>> => sendExposures(d, c.jira, c.accountId, ids);

export async function rescan(d: Deps, c: Caller, retractionId: string): Promise<boolean> {
  await requireAnyAgent(c.jira);
  if (!(await getRetraction(d.db, retractionId))) return false;
  await d.enqueue([{ type: 'scan', retractionId }]);
  return true;
}

// ---------------------------------------------------------------------------------------------
// Admin

export async function getSettings(d: Deps, c: Caller) {
  await requireAdmin(c.jira);
  const [settings, desks, spaces] = await Promise.all([loadSettings(d.kv), c.jira.serviceDesks(), c.confluence.listSpaces()]);
  return { settings, options: { projects: desks.map((x) => ({ key: x.projectKey, name: x.projectName })), spaces } };
}

export async function updateSettings(d: Deps, c: Caller, patch: unknown): Promise<{ ok: true; settings: Settings } | { ok: false; errors: string[] }> {
  await requireAdmin(c.jira);
  const parsed = SettingsSchema.partial().safeParse(patch);
  if (!parsed.success) return { ok: false, errors: parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`) };
  const clean = Object.fromEntries(Object.entries(parsed.data).filter(([, v]) => v !== undefined)) as Partial<Settings>;
  const settings = await saveSettings(d.kv, clean);
  return { ok: true, settings };
}

export async function backfill(d: Deps, c: Caller): Promise<{ jobId: string | null }> {
  await requireAdmin(c.jira);
  return { jobId: await startBackfill(d, c.accountId) };
}

export async function exportAudit(d: Deps, c: Caller, since?: string): Promise<string> {
  await requireAdmin(c.jira);
  return auditCsv(await listAudit(d.db, since ? { since, limit: 5000 } : { limit: 5000 }));
}

// ---------------------------------------------------------------------------------------------
// Rovo actions. Inputs are model-derived: they select data, never grant access.

export async function actionCheckClaim(d: Deps, c: Caller, text: unknown): Promise<CheckResult & { note: string }> {
  await requireAnyAgent(c.jira);
  const body = typeof text === 'string' ? text.slice(0, CHECK_TEXT_MAX) : '';
  const result = await checkClaim(d, c.confluence, body);
  return {
    ...result,
    note: result.ok
      ? `No outdated facts found against ${result.checkedCorrections} active corrections.`
      : `This text repeats ${result.warnings.length} fact(s) the knowledge base has since corrected.`,
  };
}

export async function actionListRetractions(d: Deps, c: Caller, input: { pageTitle?: unknown; state?: unknown }) {
  await requireAnyAgent(c.jira);
  const state = input.state === 'scanning' || input.state === 'ready' || input.state === 'remediating' || input.state === 'closed' ? input.state : undefined;
  const all = await summariesFor(d, await listRetractions(d.db, { ...(state ? { state } : {}), limit: 50 }));
  const q = typeof input.pageTitle === 'string' ? input.pageTitle.trim().toLowerCase() : '';
  const visible: RetractionSummary[] = [];
  for (const s of all.filter((x) => !q || x.page.title.toLowerCase().includes(q))) if (await canViewPage(c.confluence, s.page.id)) visible.push(s);
  return { retractions: visible.slice(0, 20) };
}

export async function actionGetExposures(d: Deps, c: Caller, issueKey: unknown) {
  if (typeof issueKey !== 'string' || !/^[A-Z][A-Z0-9_]*-\d+$/.test(issueKey.trim())) return { error: 'Give a request key such as SUP-123.' };
  return { exposures: await issueExposures(d, c, issueKey.trim()) };
}

const day = (iso: string): string => iso.slice(0, 10);

export async function actionExplainRetraction(d: Deps, c: Caller, retractionId: unknown) {
  if (typeof retractionId !== 'string' || !/^[0-9A-Fa-f]{32}$/.test(retractionId)) return { error: 'Give a retraction id from list-retractions.' };
  const detail = await retractionDetail(d, c, retractionId.toUpperCase());
  if (!detail) return { error: 'No retraction with that id.' };
  const r = detail.retraction;
  const hours = Math.round((Date.parse(r.correctedAt) - Date.parse(r.wrongSinceAt)) / 3_600_000);
  const lasted = hours < 1 ? 'less than an hour' : hours < 48 ? `about ${hours} hour(s)` : `${Math.round(hours / 24)} days`;
  const n = r.counts;
  const explanation = [
    `${detail.pageVisible ? `"${r.page.title}"` : 'A restricted article'} said ${r.oldValue ?? 'something incorrect'} about ${r.subject || 'this topic'} from version ${r.wrongSinceVersion} (${day(r.wrongSinceAt)}) until it was corrected to ${r.newValue ?? 'the current text'} on ${day(r.correctedAt)}, a window of ${lasted}.`,
    `Retract checked ${n.candidates} comments from that window and found ${n.exact} exact and ${n.probable} probable cases where an agent repeated it, plus ${n.possible} possible ones held for review.`,
    `${n.sent} correction(s) have been sent so far; nothing is sent without an agent approving it.`,
  ].join(' ');
  return { explanation, retraction: r };
}

export async function actionStageCorrection(d: Deps, c: Caller, exposureId: unknown, draft: unknown) {
  if (typeof exposureId !== 'string' || !/^[0-9A-Fa-f]{32}$/.test(exposureId)) return { error: 'Give an exposure id from get-exposures.' };
  const e = await getExposure(d.db, exposureId.toUpperCase());
  if (!e) return { error: 'No exposure with that id.' };
  if (typeof draft !== 'string' || !draft.trim()) return { error: 'Give the reply text to stage.' };
  const res = await editExposureDraft(d, c.jira, c.accountId, e.id, draft);
  return res.ok
    ? { staged: true, note: `Draft staged on ${e.issueKey}. An agent still has to approve and send it from Retract.` }
    : { staged: false, reason: res.reason };
}
