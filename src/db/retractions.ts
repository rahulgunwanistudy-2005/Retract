import type { ExposureFeatures, ReasonCode, Tier } from '@retract/engine';
import { hash } from '@retract/engine';
import { chunk, fromSqlTime, newId, placeholders, toSqlTime, type Db } from './db';

export type RetractionState = 'scanning' | 'ready' | 'remediating' | 'closed';

export interface Retraction {
  id: string;
  claimChangeId: string;
  pageId: string;
  wrongSinceVersion: number;
  wrongSinceAt: string;
  correctedAt: string;
  state: RetractionState;
  counts: { exact: number; probable: number; possible: number; sent: number; candidates: number };
  createdBy: string;
  createdAt: string;
  updatedAt: string;
}

interface RetractionRow {
  id: string;
  claim_change_id: string;
  page_id: string;
  wrong_since_version: number;
  wrong_since_at: unknown;
  corrected_at: unknown;
  state: RetractionState;
  n_exact: number;
  n_probable: number;
  n_possible: number;
  n_sent: number;
  n_candidates: number;
  created_by: string;
  created_at: unknown;
  updated_at: unknown;
}

const RCOLS = `HEX(id) AS id, HEX(claim_change_id) AS claim_change_id, page_id, wrong_since_version, wrong_since_at, corrected_at, state,
  n_exact, n_probable, n_possible, n_sent, n_candidates, created_by, created_at, updated_at`;

const toRetraction = (r: RetractionRow): Retraction => ({
  id: r.id,
  claimChangeId: r.claim_change_id,
  pageId: r.page_id,
  wrongSinceVersion: Number(r.wrong_since_version),
  wrongSinceAt: fromSqlTime(r.wrong_since_at),
  correctedAt: fromSqlTime(r.corrected_at),
  state: r.state,
  counts: { exact: Number(r.n_exact), probable: Number(r.n_probable), possible: Number(r.n_possible), sent: Number(r.n_sent), candidates: Number(r.n_candidates) },
  createdBy: r.created_by,
  createdAt: fromSqlTime(r.created_at),
  updatedAt: fromSqlTime(r.updated_at),
});

/** One retraction per claim. Returns the existing id when the claim was already retracted. */
export async function createRetraction(
  db: Db,
  r: { claimChangeId: string; pageId: string; wrongSinceVersion: number; wrongSinceAt: string; correctedAt: string; createdBy: string; now: string },
): Promise<string> {
  const id = newId();
  await db.exec(
    `INSERT IGNORE INTO retraction (id, claim_change_id, page_id, wrong_since_version, wrong_since_at, corrected_at, state, created_by, created_at, updated_at)
     VALUES (UNHEX(?), UNHEX(?), ?, ?, ?, ?, 'scanning', ?, ?, ?)`,
    [id, r.claimChangeId, r.pageId, r.wrongSinceVersion, toSqlTime(r.wrongSinceAt), toSqlTime(r.correctedAt), r.createdBy, toSqlTime(r.now), toSqlTime(r.now)],
  );
  const rows = await db.query<{ id: string }>('SELECT HEX(id) AS id FROM retraction WHERE claim_change_id = UNHEX(?)', [r.claimChangeId]);
  return rows[0]!.id;
}

export async function getRetraction(db: Db, id: string): Promise<Retraction | null> {
  const rows = await db.query<RetractionRow>(`SELECT ${RCOLS} FROM retraction WHERE id = UNHEX(?)`, [id]);
  return rows[0] ? toRetraction(rows[0]) : null;
}

export async function listRetractions(db: Db, opts: { state?: RetractionState; pageIds?: readonly string[]; since?: string; limit?: number } = {}): Promise<Retraction[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.state) {
    where.push('state = ?');
    params.push(opts.state);
  }
  if (opts.since) {
    where.push('created_at >= ?');
    params.push(toSqlTime(opts.since));
  }
  if (opts.pageIds) {
    if (opts.pageIds.length === 0) return [];
    where.push(`page_id IN (${placeholders(opts.pageIds.length)})`);
    params.push(...opts.pageIds);
  }
  const limit = Math.max(1, Math.min(opts.limit ?? 100, 500));
  const rows = await db.query<RetractionRow>(`SELECT ${RCOLS} FROM retraction ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY created_at DESC LIMIT ${limit}`, params);
  return rows.map(toRetraction);
}

export async function setRetractionState(db: Db, id: string, state: RetractionState, now: string): Promise<void> {
  await db.exec('UPDATE retraction SET state = ?, updated_at = ? WHERE id = UNHEX(?)', [state, toSqlTime(now), id]);
}

/** Recount tiers and sends from the exposure table (one statement). */
export async function refreshCounts(db: Db, id: string, candidates: number | null, now: string): Promise<void> {
  await db.exec(
    `UPDATE retraction r SET
       n_exact = (SELECT COUNT(*) FROM exposure e WHERE e.retraction_id = r.id AND e.tier = 'exact' AND e.state <> 'dismissed'),
       n_probable = (SELECT COUNT(*) FROM exposure e WHERE e.retraction_id = r.id AND e.tier = 'probable' AND e.state <> 'dismissed'),
       n_possible = (SELECT COUNT(*) FROM exposure e WHERE e.retraction_id = r.id AND e.tier = 'possible' AND e.state <> 'dismissed'),
       n_sent = (SELECT COUNT(*) FROM exposure e WHERE e.retraction_id = r.id AND e.state = 'sent'),
       n_candidates = COALESCE(?, n_candidates),
       updated_at = ?
     WHERE r.id = UNHEX(?)`,
    [candidates, toSqlTime(now), id],
  );
}

// ---------------------------------------------------------------------------------------------
// Exposures

export type ExposureState = 'held' | 'drafted' | 'approved' | 'sending' | 'sent' | 'dismissed' | 'failed';

export interface Evidence {
  snippets: Array<{ text: string; offset: number }>;
}

export interface Exposure {
  id: string;
  retractionId: string;
  issueKey: string;
  commentId: string;
  toldAt: string;
  tier: Tier;
  score: number;
  reasons: ReasonCode[];
  features: ExposureFeatures;
  evidence: Evidence | null;
  state: ExposureState;
  draft: string | null;
  draftSource: 'template' | 'llm' | 'human' | null;
  decidedBy: string | null;
  decidedAt: string | null;
  dismissReason: string | null;
  sentCommentId: string | null;
  idempotencyKey: string;
  error: string | null;
  updatedAt: string;
}

interface ExposureRow {
  id: string;
  retraction_id: string;
  issue_key: string;
  comment_id: string;
  told_at: unknown;
  tier: Tier;
  score: number;
  reasons: string;
  features_json: string;
  evidence_json: string | null;
  state: ExposureState;
  draft: string | null;
  draft_source: Exposure['draftSource'];
  decided_by: string | null;
  decided_at: unknown;
  dismiss_reason: string | null;
  sent_comment_id: string | null;
  idempotency_key: string;
  error: string | null;
  updated_at: unknown;
}

const ECOLS = `HEX(id) AS id, HEX(retraction_id) AS retraction_id, issue_key, comment_id, told_at, tier, score, reasons, features_json, evidence_json,
  state, draft, draft_source, decided_by, decided_at, dismiss_reason, sent_comment_id, idempotency_key, error, updated_at`;

const toExposure = (r: ExposureRow): Exposure => ({
  id: r.id,
  retractionId: r.retraction_id,
  issueKey: r.issue_key,
  commentId: r.comment_id,
  toldAt: fromSqlTime(r.told_at),
  tier: r.tier,
  score: Number(r.score),
  reasons: (r.reasons ? r.reasons.split(',') : []) as ReasonCode[],
  features: JSON.parse(r.features_json) as ExposureFeatures,
  evidence: r.evidence_json ? (JSON.parse(r.evidence_json) as Evidence) : null,
  state: r.state,
  draft: r.draft,
  draftSource: r.draft_source,
  decidedBy: r.decided_by,
  decidedAt: r.decided_at ? fromSqlTime(r.decided_at) : null,
  dismissReason: r.dismiss_reason,
  sentCommentId: r.sent_comment_id,
  idempotencyKey: r.idempotency_key,
  error: r.error,
  updatedAt: fromSqlTime(r.updated_at),
});

/** Idempotency key: one exposure per (retraction, comment), stable across rescans. */
export function exposureKey(retractionId: string, commentId: string): string {
  return `${hash(`${retractionId}:${commentId}`)}${hash(`${commentId}:${retractionId}`)}${hash(retractionId)}${hash(commentId)}`;
}

export interface NewExposure {
  issueKey: string;
  commentId: string;
  toldAt: string;
  tier: Tier;
  score: number;
  reasons: readonly ReasonCode[];
  features: ExposureFeatures;
  evidence: Evidence;
  draft: string | null;
  draftSource: 'template' | 'llm' | null;
}

/**
 * Insert or refresh exposures from a (re)scan. A rescan may change tier and evidence, but never
 * touches a decision a human already made (approved, sent, dismissed, or a human-edited draft).
 */
export async function upsertExposures(db: Db, retractionId: string, items: readonly NewExposure[], now: string): Promise<void> {
  for (const part of chunk(items, 50)) {
    const params: unknown[] = [];
    for (const e of part) {
      params.push(
        newId(), retractionId, e.issueKey, e.commentId, toSqlTime(e.toldAt), e.tier, e.score, e.reasons.join(','), JSON.stringify(e.features),
        JSON.stringify(e.evidence), e.tier === 'possible' ? 'held' : e.draft ? 'drafted' : 'held', e.draft, e.draftSource, exposureKey(retractionId, e.commentId), toSqlTime(now),
      );
    }
    await db.exec(
      `INSERT INTO exposure (id, retraction_id, issue_key, comment_id, told_at, tier, score, reasons, features_json, evidence_json, state, draft, draft_source, idempotency_key, updated_at)
       VALUES ${part.map(() => '(UNHEX(?), UNHEX(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}
       ON DUPLICATE KEY UPDATE
         tier = IF(state IN ('held','drafted','failed'), VALUES(tier), tier),
         score = VALUES(score), reasons = VALUES(reasons), features_json = VALUES(features_json), evidence_json = VALUES(evidence_json),
         draft = IF(draft_source = 'human' OR state NOT IN ('held','drafted'), draft, VALUES(draft)),
         draft_source = IF(draft_source = 'human' OR state NOT IN ('held','drafted'), draft_source, VALUES(draft_source)),
         state = IF(state IN ('held','drafted'), VALUES(state), state),
         updated_at = VALUES(updated_at)`,
      params,
    );
  }
}

export async function getExposure(db: Db, id: string): Promise<Exposure | null> {
  const rows = await db.query<ExposureRow>(`SELECT ${ECOLS} FROM exposure WHERE id = UNHEX(?)`, [id]);
  return rows[0] ? toExposure(rows[0]) : null;
}

export async function listExposures(db: Db, retractionId: string, opts: { tier?: Tier; states?: readonly ExposureState[]; limit?: number } = {}): Promise<Exposure[]> {
  const where = ['retraction_id = UNHEX(?)'];
  const params: unknown[] = [retractionId];
  if (opts.tier) {
    where.push('tier = ?');
    params.push(opts.tier);
  }
  if (opts.states?.length) {
    where.push(`state IN (${placeholders(opts.states.length)})`);
    params.push(...opts.states);
  }
  const limit = Math.max(1, Math.min(opts.limit ?? 500, 2000));
  const rows = await db.query<ExposureRow>(`SELECT ${ECOLS} FROM exposure WHERE ${where.join(' AND ')} ORDER BY FIELD(tier, 'exact', 'probable', 'possible'), score DESC LIMIT ${limit}`, params);
  return rows.map(toExposure);
}

export async function listExposuresForIssue(db: Db, issueKey: string): Promise<Exposure[]> {
  const rows = await db.query<ExposureRow>(`SELECT ${ECOLS} FROM exposure WHERE issue_key = ? ORDER BY told_at`, [issueKey]);
  return rows.map(toExposure);
}

/**
 * Guarded state transition: only moves when the current state is one of `from`. Returns whether
 * the row moved, so two approvers or a double-click cannot both win.
 */
export async function transitionExposure(
  db: Db,
  id: string,
  from: readonly ExposureState[],
  to: ExposureState,
  patch: { by?: string; now: string; draft?: string; dismissReason?: string; sentCommentId?: string; error?: string | null },
): Promise<boolean> {
  const sets = ['state = ?', 'updated_at = ?'];
  const params: unknown[] = [to, toSqlTime(patch.now)];
  if (patch.by !== undefined) {
    sets.push('decided_by = ?', 'decided_at = ?');
    params.push(patch.by, toSqlTime(patch.now));
  }
  if (patch.draft !== undefined) {
    sets.push("draft = ?", "draft_source = 'human'");
    params.push(patch.draft);
  }
  if (patch.dismissReason !== undefined) {
    sets.push('dismiss_reason = ?');
    params.push(patch.dismissReason.slice(0, 512));
  }
  if (patch.sentCommentId !== undefined) {
    sets.push('sent_comment_id = ?');
    params.push(patch.sentCommentId);
  }
  if (patch.error !== undefined) {
    sets.push('error = ?');
    params.push(patch.error?.slice(0, 1024) ?? null);
  }
  const res = await db.exec(`UPDATE exposure SET ${sets.join(', ')} WHERE id = UNHEX(?) AND state IN (${placeholders(from.length)})`, [...params, id, ...from]);
  return res.affectedRows > 0;
}

/** Edit a draft without changing state (held or drafted only). */
export async function editDraft(db: Db, id: string, draft: string, now: string): Promise<boolean> {
  const res = await db.exec(`UPDATE exposure SET draft = ?, draft_source = 'human', updated_at = ? WHERE id = UNHEX(?) AND state IN ('held','drafted','failed')`, [draft, toSqlTime(now), id]);
  return res.affectedRows > 0;
}

/** Comment ids Retract itself posted; never treated as exposures. */
export async function sentCommentIds(db: Db, among: readonly string[]): Promise<Set<string>> {
  const out = new Set<string>();
  for (const part of chunk(among, 1000)) {
    const rows = await db.query<{ sent_comment_id: string }>(`SELECT sent_comment_id FROM exposure WHERE sent_comment_id IN (${placeholders(part.length)})`, part);
    for (const r of rows) out.add(r.sent_comment_id);
  }
  return out;
}

/** Sends interrupted mid-flight (state 'sending' and untouched since the cutoff). */
export async function stuckSends(db: Db, olderThan: string, limit = 50): Promise<Exposure[]> {
  const rows = await db.query<ExposureRow>(`SELECT ${ECOLS} FROM exposure WHERE state = 'sending' AND updated_at < ? ORDER BY updated_at LIMIT ${limit | 0}`, [toSqlTime(olderThan)]);
  return rows.map(toExposure);
}

/**
 * Retention for exposures: once a decision is final (sent or dismissed) and the reply it quotes is
 * older than the cutoff, drop the quoted evidence. The decision, draft and audit trail stay.
 */
export async function clearSettledEvidence(db: Db, cutoff: string): Promise<number> {
  const res = await db.exec("UPDATE exposure SET evidence_json = NULL WHERE told_at < ? AND state IN ('sent', 'dismissed') AND evidence_json IS NOT NULL", [toSqlTime(cutoff)]);
  return res.affectedRows;
}
