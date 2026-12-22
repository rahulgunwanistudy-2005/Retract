/**
 * Editor decision -> retraction -> scan.
 *
 * The editor classifies each pending claim. Only "correction" opens a retraction: a policy that
 * changed on purpose was true when the agent said it, so there is nothing to retract.
 * The scan finds comments told during the wrong window [wrongSinceAt, correctedAt), scores them,
 * drafts a reply for Exact and Probable ones, and holds Possible ones without a draft.
 */
import {
  chooseDraft,
  computeFeatures,
  DraftReply,
  draftPrompt,
  llmJson,
  scoreExposure,
  type DraftFacts,
  type ExposureFeatures,
  type ReasonCode,
  type RetractionTarget,
  type Tier,
} from '@retract/engine';
import { classifyClaim, getClaim, type ClaimChange, type ClaimStatus } from '../db/claims';
import { candidateIdsByLink, candidateIdsByTerms, candidateIdsByValue, corpusStats, loadCandidates } from '../db/comments';
import { audit } from '../db/ops';
import { getPage, getSnapshot } from '../db/pages';
import { createRetraction, getRetraction, refreshCounts, sentCommentIds, setRetractionState, upsertExposures, type NewExposure, type Retraction } from '../db/retractions';
import { CHANNEL } from '../platform/realtime';
import { valueOptions, type Settings } from '../platform/settings';
import { snapshotLoader } from './ingest';
import { confluenceApp, llmOf, settingsOf, type Deps } from './deps';

export type ClassifyOutcome =
  | { ok: true; status: Exclude<ClaimStatus, 'pending'>; retractionId: string | null }
  | { ok: false; reason: 'not_found' | 'already_classified' | 'bad_version' };

export async function classifyChange(
  d: Deps,
  actorId: string,
  claimId: string,
  decision: Exclude<ClaimStatus, 'pending'>,
  wrongSinceVersion?: number,
): Promise<ClassifyOutcome> {
  const claim = await getClaim(d.db, claimId);
  if (!claim) return { ok: false, reason: 'not_found' };
  if (claim.status !== 'pending') return { ok: false, reason: 'already_classified' };

  let wrongSince = claim.wrongSince;
  if (wrongSinceVersion !== undefined) {
    if (!Number.isInteger(wrongSinceVersion) || wrongSinceVersion < 1 || wrongSinceVersion > claim.fromVersion) return { ok: false, reason: 'bad_version' };
    const snap = await snapshotLoader(d, confluenceApp(d), claim.pageId)(wrongSinceVersion);
    if (!snap) return { ok: false, reason: 'bad_version' };
    wrongSince = { version: snap.version, at: snap.createdAt, authorId: snap.authorId, sentence: claim.oldSentence };
  }
  const now = d.now();
  const changed = await classifyClaim(d.db, claimId, decision, actorId, now, wrongSinceVersion !== undefined && wrongSince ? wrongSince : undefined);
  if (!changed) return { ok: false, reason: 'already_classified' };
  await audit(d.db, { at: now, actorId, action: `claim.${decision}`, targetType: 'claim', targetId: claimId, detail: { suggestion: claim.suggestion, wrongSinceVersion: wrongSince?.version ?? null } });
  if (decision !== 'correction') return { ok: true, status: decision, retractionId: null };

  const corrected = await getSnapshot(d.db, claim.pageId, claim.toVersion);
  const since = wrongSince ?? { version: claim.fromVersion, at: corrected?.createdAt ?? now, authorId: null, sentence: claim.oldSentence };
  const retractionId = await createRetraction(d.db, {
    claimChangeId: claimId,
    pageId: claim.pageId,
    wrongSinceVersion: since.version,
    wrongSinceAt: since.at,
    correctedAt: corrected?.createdAt ?? now,
    createdBy: actorId,
    now,
  });
  await audit(d.db, { at: now, actorId, action: 'retraction.create', targetType: 'retraction', targetId: retractionId, detail: { claimId } });
  await d.enqueue([{ type: 'scan', retractionId }]);
  return { ok: true, status: 'correction', retractionId };
}

export interface ScanResult {
  candidates: number;
  exact: number;
  probable: number;
  possible: number;
  /** Where the draft came from, and why the model's was not used. Codes only, for the log. */
  draft: string;
}

const CAP_LINK = 1000;
const CAP_VALUE = 1000;
const CAP_TERMS = 500;

/**
 * Candidate generation: comments in the wrong window that link the page, state the old value, or
 * share the subject's primary terms, minus corrections Retract itself posted. Indexed lookups only.
 */
export async function candidateIds(d: Deps, r: Pick<Retraction, 'pageId' | 'wrongSinceAt' | 'correctedAt'>, claim: Pick<ClaimChange, 'oldValueKey' | 'subjectTerms'>): Promise<Set<string>> {
  const window = { start: r.wrongSinceAt, end: r.correctedAt };
  const primary = claim.subjectTerms.filter((t) => t.weight >= 1).map((t) => t.term);
  const ids = new Set<string>(await candidateIdsByLink(d.db, r.pageId, window, CAP_LINK));
  if (claim.oldValueKey) for (const id of await candidateIdsByValue(d.db, claim.oldValueKey, window, CAP_VALUE)) ids.add(id);
  for (const id of await candidateIdsByTerms(d.db, primary, window, CAP_TERMS)) ids.add(id);
  for (const id of await sentCommentIds(d.db, [...ids])) ids.delete(id);
  return ids;
}

export async function scanRetraction(d: Deps, retractionId: string): Promise<ScanResult | null> {
  const r = await getRetraction(d.db, retractionId);
  if (!r) return null;
  const claim = await getClaim(d.db, r.claimChangeId);
  const page = await getPage(d.db, r.pageId);
  if (!claim || !page) return null;
  const settings = await settingsOf(d);
  const values = valueOptions(settings);

  const target: RetractionTarget = {
    page: { pageId: page.pageId, spaceKey: page.spaceKey, title: page.title },
    oldValueKey: claim.oldValueKey,
    newValueKey: claim.newValueKey,
    subjectTerms: claim.subjectTerms,
    wrongSinceAt: r.wrongSinceAt,
    correctedAt: r.correctedAt,
  };
  const ids = await candidateIds(d, r, claim);

  const termList = claim.subjectTerms.map((t) => t.term);
  const candidates = await loadCandidates(d.db, [...ids], termList, values);
  const stats = await corpusStats(d.db, termList);

  const scored: Array<{ c: (typeof candidates)[number]; tier: Tier; score: number; reasons: ReasonCode[]; features: ExposureFeatures }> = [];
  for (const c of candidates) {
    const features = computeFeatures(c, target, stats);
    const res = scoreExposure(features, settings.thresholds);
    if (res.tier) scored.push({ c, tier: res.tier, score: res.score, reasons: res.reasons, features });
  }

  const draft = scored.some((s) => s.tier !== 'possible') ? await draftFor(d, settings, claim, page.title, page.webUrl ?? '') : null;
  const items: NewExposure[] = scored.map((s) => ({
    issueKey: s.c.issueKey,
    commentId: s.c.commentId,
    toldAt: s.c.createdAt,
    tier: s.tier,
    score: s.score,
    reasons: s.reasons,
    features: s.features,
    evidence: { snippets: s.c.snippets },
    draft: s.tier === 'possible' ? null : draft?.text ?? null,
    draftSource: s.tier === 'possible' || !draft ? null : draft.source,
  }));
  const now = d.now();
  await upsertExposures(d.db, retractionId, items, now);
  await refreshCounts(d.db, retractionId, candidates.length, now);
  if (r.state === 'scanning') await setRetractionState(d.db, retractionId, 'ready', now);
  const result: ScanResult = {
    candidates: candidates.length,
    exact: items.filter((i) => i.tier === 'exact').length,
    probable: items.filter((i) => i.tier === 'probable').length,
    possible: items.filter((i) => i.tier === 'possible').length,
    draft: draft ? draft.source + (draft.why ? `(${draft.why})` : '') : 'none',
  };
  await d.publish(CHANNEL, { kind: 'scan', id: retractionId, done: result.exact + result.probable + result.possible, total: result.candidates, state: 'done' });
  return result;
}

/**
 * One draft per retraction. Retract never stores customer names, so the draft greets without one
 * and is identical for every request; the agent can personalise it before approving.
 */
async function draftFor(d: Deps, settings: Settings, claim: ClaimChange, pageTitle: string, pageUrl: string): Promise<{ text: string; source: 'llm' | 'template'; why: string }> {
  const facts: DraftFacts = {
    customerName: null,
    subject: claim.subject,
    attribute: claim.attribute,
    oldText: claim.oldValueRaw,
    newText: claim.newValueRaw,
    oldSentence: claim.oldSentence,
    newSentence: claim.newSentence,
    pageTitle,
    pageUrl,
    tone: settings.tone,
  };
  const lint = { newValueKey: claim.newValueKey, oldValueKey: claim.oldValueKey, pageUrl, allowedQuotes: [claim.oldSentence, claim.newSentence ?? ''], values: valueOptions(settings) };
  const llm = await llmOf(d, settings, 'quality');
  let llmDraft: string | null = null;
  let why = settings.llmEnabled ? 'no model available' : 'turned off';
  if (llm) {
    const res = await llmJson(llm, draftPrompt({ ...facts, tone: settings.tone }), DraftReply);
    if (res.ok) llmDraft = res.value.draft;
    else why = res.error.slice(0, 200);
  }
  const chosen = chooseDraft(llmDraft, facts, lint);
  return { text: chosen.text, source: chosen.source, why: chosen.source === 'llm' ? '' : chosen.problems.join(',') || why };
}
