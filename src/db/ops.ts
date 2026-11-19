/** Jobs (resumable cursors), audit log, and eval labels. */
import { fromSqlTime, newId, toSqlTime, type Db } from './db';

export type JobKind = 'backfill' | 'match' | 'remediate' | 'seed' | 'reconcile' | 'eval' | 'retention';
export type JobState = 'queued' | 'running' | 'done' | 'failed' | 'cancelled';

export interface Job<C = unknown> {
  id: string;
  kind: JobKind;
  target: string;
  state: JobState;
  cursor: C | null;
  done: number;
  total: number | null;
  error: string | null;
  startedAt: string;
  updatedAt: string;
}

interface JobRow {
  id: string;
  kind: JobKind;
  target: string;
  state: JobState;
  cursor_json: string | null;
  done: number;
  total: number | null;
  error: string | null;
  started_at: unknown;
  updated_at: unknown;
}

const toJob = <C>(r: JobRow): Job<C> => ({
  id: r.id,
  kind: r.kind,
  target: r.target,
  state: r.state,
  cursor: r.cursor_json ? (JSON.parse(r.cursor_json) as C) : null,
  done: Number(r.done),
  total: r.total === null ? null : Number(r.total),
  error: r.error,
  startedAt: fromSqlTime(r.started_at),
  updatedAt: fromSqlTime(r.updated_at),
});

const JCOLS = 'HEX(id) AS id, kind, target, state, cursor_json, done, total, error, started_at, updated_at';

export async function createJob(db: Db, kind: JobKind, target: string, now: string, total: number | null = null): Promise<string> {
  const id = newId();
  await db.exec(`INSERT INTO job (id, kind, target, state, done, total, started_at, updated_at) VALUES (UNHEX(?), ?, ?, 'queued', 0, ?, ?, ?)`, [id, kind, target.slice(0, 255), total, toSqlTime(now), toSqlTime(now)]);
  return id;
}

export async function getJob<C = unknown>(db: Db, id: string): Promise<Job<C> | null> {
  const rows = await db.query<JobRow>(`SELECT ${JCOLS} FROM job WHERE id = UNHEX(?)`, [id]);
  return rows[0] ? toJob<C>(rows[0]) : null;
}

export async function latestJob<C = unknown>(db: Db, kind: JobKind, target?: string): Promise<Job<C> | null> {
  const rows = target
    ? await db.query<JobRow>(`SELECT ${JCOLS} FROM job WHERE kind = ? AND target = ? ORDER BY updated_at DESC LIMIT 1`, [kind, target])
    : await db.query<JobRow>(`SELECT ${JCOLS} FROM job WHERE kind = ? ORDER BY updated_at DESC LIMIT 1`, [kind]);
  return rows[0] ? toJob<C>(rows[0]) : null;
}

export async function updateJob(db: Db, id: string, patch: { state?: JobState; cursor?: unknown; done?: number; total?: number | null; error?: string | null; now: string }): Promise<void> {
  const sets = ['updated_at = ?'];
  const params: unknown[] = [toSqlTime(patch.now)];
  if (patch.state) sets.push('state = ?'), params.push(patch.state);
  if (patch.cursor !== undefined) sets.push('cursor_json = ?'), params.push(JSON.stringify(patch.cursor));
  if (patch.done !== undefined) sets.push('done = ?'), params.push(patch.done);
  if (patch.total !== undefined) sets.push('total = ?'), params.push(patch.total);
  if (patch.error !== undefined) sets.push('error = ?'), params.push(patch.error?.slice(0, 1024) ?? null);
  await db.exec(`UPDATE job SET ${sets.join(', ')} WHERE id = UNHEX(?)`, [...params, id]);
}

// ---------------------------------------------------------------------------------------------

export interface AuditEvent {
  id: string;
  at: string;
  actorId: string;
  action: string;
  targetType: string;
  targetId: string;
  detail: Record<string, unknown> | null;
}

export async function audit(db: Db, e: Omit<AuditEvent, 'id'>): Promise<void> {
  await db.exec('INSERT INTO audit_event (id, at, actor_id, action, target_type, target_id, detail_json) VALUES (UNHEX(?), ?, ?, ?, ?, ?, ?)', [
    newId(),
    toSqlTime(e.at),
    e.actorId,
    e.action,
    e.targetType,
    e.targetId,
    e.detail ? JSON.stringify(e.detail) : null,
  ]);
}

export async function listAudit(db: Db, opts: { since?: string; targetId?: string; limit?: number } = {}): Promise<AuditEvent[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.since) where.push('at >= ?'), params.push(toSqlTime(opts.since));
  if (opts.targetId) where.push('target_id = ?'), params.push(opts.targetId);
  const limit = Math.max(1, Math.min(opts.limit ?? 1000, 5000));
  const rows = await db.query<{ id: string; at: unknown; actor_id: string; action: string; target_type: string; target_id: string; detail_json: string | null }>(
    `SELECT HEX(id) AS id, at, actor_id, action, target_type, target_id, detail_json FROM audit_event ${where.length ? `WHERE ${where.join(' AND ')}` : ''} ORDER BY at DESC LIMIT ${limit}`,
    params,
  );
  return rows.map((r) => ({ id: r.id, at: fromSqlTime(r.at), actorId: r.actor_id, action: r.action, targetType: r.target_type, targetId: r.target_id, detail: r.detail_json ? (JSON.parse(r.detail_json) as Record<string, unknown>) : null }));
}

/** RFC 4180 CSV for the audit export. */
export function auditCsv(events: readonly AuditEvent[]): string {
  const esc = (v: string): string => (/[",\n]/.test(v) ? `"${v.replace(/"/g, '""')}"` : v);
  const lines = ['at,actor_id,action,target_type,target_id,detail'];
  for (const e of events) lines.push([e.at, e.actorId, e.action, e.targetType, e.targetId, e.detail ? JSON.stringify(e.detail) : ''].map(esc).join(','));
  return lines.join('\n') + '\n';
}

// ---------------------------------------------------------------------------------------------
// Eval labels (demo scenario only; production matching never reads this table).

export async function saveEvalLabel(db: Db, l: { commentId: string; scenarioId: string; refunds: string | null; planUsers: string | null; note: string }): Promise<void> {
  await db.exec(
    'INSERT INTO eval_label (comment_id, scenario_id, label_refunds, label_plan_users, note) VALUES (?, ?, ?, ?, ?) ON DUPLICATE KEY UPDATE scenario_id = VALUES(scenario_id), label_refunds = VALUES(label_refunds), label_plan_users = VALUES(label_plan_users), note = VALUES(note)',
    [l.commentId, l.scenarioId, l.refunds, l.planUsers, l.note.slice(0, 255)],
  );
}

export async function listEvalLabels(db: Db): Promise<Array<{ commentId: string; scenarioId: string; refunds: string | null; planUsers: string | null; note: string }>> {
  const rows = await db.query<{ comment_id: string; scenario_id: string; label_refunds: string | null; label_plan_users: string | null; note: string }>('SELECT * FROM eval_label');
  return rows.map((r) => ({ commentId: r.comment_id, scenarioId: r.scenario_id, refunds: r.label_refunds, planUsers: r.label_plan_users, note: r.note }));
}
