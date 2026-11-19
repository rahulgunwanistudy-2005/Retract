import type { ClaimKind, ExtractedClaim, Suggestion, WeightedTerm } from '@retract/engine';
import { fromSqlTime, newId, toSqlTime, type Db } from './db';

export type ClaimStatus = 'pending' | 'correction' | 'change' | 'ignored';

export interface ClaimChange {
  id: string;
  pageId: string;
  fromVersion: number;
  toVersion: number;
  blockPath: string;
  oldSentence: string;
  newSentence: string | null;
  subject: string;
  attribute: string;
  subjectTerms: WeightedTerm[];
  oldValueKey: string | null;
  oldValueRaw: string | null;
  newValueKey: string | null;
  newValueRaw: string | null;
  valueKind: ClaimKind;
  extractor: 'rule' | 'llm' | 'rule+llm';
  confidence: number;
  suggestion: Suggestion;
  suggestionReason: string | null;
  suggestionSignals: string[];
  wrongSince: { version: number; at: string; authorId: string | null; sentence: string } | null;
  status: ClaimStatus;
  classifiedBy: string | null;
  classifiedAt: string | null;
  createdAt: string;
}

interface ClaimRow {
  id: string;
  page_id: string;
  from_version: number;
  to_version: number;
  block_path: string;
  old_sentence: string;
  new_sentence: string | null;
  subject: string;
  attribute: string;
  subject_terms_json: string;
  old_value_key: string | null;
  old_value_raw: string | null;
  new_value_key: string | null;
  new_value_raw: string | null;
  value_kind: string;
  extractor: ClaimChange['extractor'];
  confidence: number;
  suggestion: Suggestion;
  suggestion_reason: string | null;
  suggestion_signals: string | null;
  wrong_since_version: number | null;
  wrong_since_at: unknown;
  wrong_since_author: string | null;
  wrong_since_sentence: string | null;
  status: ClaimStatus;
  classified_by: string | null;
  classified_at: unknown;
  created_at: unknown;
}

const COLUMN_NAMES = [
  'page_id', 'from_version', 'to_version', 'block_path', 'old_sentence', 'new_sentence', 'subject', 'attribute', 'subject_terms_json',
  'old_value_key', 'old_value_raw', 'new_value_key', 'new_value_raw', 'value_kind', 'extractor', 'confidence', 'suggestion',
  'suggestion_reason', 'suggestion_signals', 'wrong_since_version', 'wrong_since_at', 'wrong_since_author', 'wrong_since_sentence',
  'status', 'classified_by', 'classified_at', 'created_at',
];
const cols = (alias = ''): string => {
  const a = alias ? `${alias}.` : '';
  return [`HEX(${a}id) AS id`, ...COLUMN_NAMES.map((c) => `${a}${c}`)].join(', ');
};
const COLS = cols();

const toClaim = (r: ClaimRow): ClaimChange => ({
  id: r.id,
  pageId: r.page_id,
  fromVersion: Number(r.from_version),
  toVersion: Number(r.to_version),
  blockPath: r.block_path,
  oldSentence: r.old_sentence,
  newSentence: r.new_sentence,
  subject: r.subject,
  attribute: r.attribute,
  subjectTerms: JSON.parse(r.subject_terms_json) as WeightedTerm[],
  oldValueKey: r.old_value_key,
  oldValueRaw: r.old_value_raw,
  newValueKey: r.new_value_key,
  newValueRaw: r.new_value_raw,
  valueKind: r.value_kind as ClaimKind,
  extractor: r.extractor,
  confidence: Number(r.confidence),
  suggestion: r.suggestion,
  suggestionReason: r.suggestion_reason,
  suggestionSignals: r.suggestion_signals ? r.suggestion_signals.split(',') : [],
  wrongSince:
    r.wrong_since_version !== null && r.wrong_since_at
      ? { version: Number(r.wrong_since_version), at: fromSqlTime(r.wrong_since_at), authorId: r.wrong_since_author, sentence: r.wrong_since_sentence ?? '' }
      : null,
  status: r.status,
  classifiedBy: r.classified_by,
  classifiedAt: r.classified_at ? fromSqlTime(r.classified_at) : null,
  createdAt: fromSqlTime(r.created_at),
});

export interface NewClaim {
  pageId: string;
  fromVersion: number;
  toVersion: number;
  claim: ExtractedClaim;
  suggestion: Suggestion;
  suggestionReason: string;
  suggestionSignals: readonly string[];
  wrongSince: ClaimChange['wrongSince'];
  now: string;
}

/** Insert claims for one edit. Re-ingesting the same version is a no-op (unique key). Returns ids. */
export async function insertClaims(db: Db, claims: readonly NewClaim[]): Promise<string[]> {
  const ids: string[] = [];
  for (const c of claims) {
    const id = newId();
    const x = c.claim;
    const res = await db.exec(
      `INSERT IGNORE INTO claim_change (id, page_id, from_version, to_version, block_path, old_sentence, new_sentence, subject, attribute,
        subject_terms_json, old_value_key, old_value_raw, new_value_key, new_value_raw, value_kind, extractor, confidence, suggestion,
        suggestion_reason, suggestion_signals, wrong_since_version, wrong_since_at, wrong_since_author, wrong_since_sentence, status, created_at)
       VALUES (UNHEX(?), ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending', ?)`,
      [
        id, c.pageId, c.fromVersion, c.toVersion, x.blockPath.slice(0, 255), x.oldSentence, x.newSentence, x.subject.slice(0, 255), x.attribute.slice(0, 255),
        JSON.stringify(x.subjectTerms), x.oldValue?.key ?? null, x.oldValue?.raw.slice(0, 255) ?? null, x.newValue?.key ?? null,
        x.newValue?.raw.slice(0, 255) ?? null, x.kind, x.extractor, x.confidence, c.suggestion, c.suggestionReason,
        c.suggestionSignals.join(',').slice(0, 512), c.wrongSince?.version ?? null, c.wrongSince ? toSqlTime(c.wrongSince.at) : null,
        c.wrongSince?.authorId ?? null, c.wrongSince?.sentence ?? null, toSqlTime(c.now),
      ],
    );
    if (res.affectedRows > 0) ids.push(id);
  }
  return ids;
}

export async function getClaim(db: Db, id: string): Promise<ClaimChange | null> {
  const rows = await db.query<ClaimRow>(`SELECT ${COLS} FROM claim_change WHERE id = UNHEX(?)`, [id]);
  return rows[0] ? toClaim(rows[0]) : null;
}

export async function listClaimsForPage(db: Db, pageId: string, status?: ClaimStatus): Promise<ClaimChange[]> {
  const rows = status
    ? await db.query<ClaimRow>(`SELECT ${COLS} FROM claim_change WHERE page_id = ? AND status = ? ORDER BY to_version DESC, block_path`, [pageId, status])
    : await db.query<ClaimRow>(`SELECT ${COLS} FROM claim_change WHERE page_id = ? ORDER BY to_version DESC, block_path LIMIT 200`, [pageId]);
  return rows.map(toClaim);
}

export async function countPendingClaims(db: Db, pageId: string): Promise<number> {
  const rows = await db.query<{ n: number }>(`SELECT COUNT(*) AS n FROM claim_change WHERE page_id = ? AND status = 'pending'`, [pageId]);
  return Number(rows[0]?.n ?? 0);
}

/** Record the editor's decision. Only a pending claim can be classified (no double retractions). */
export async function classifyClaim(
  db: Db,
  id: string,
  status: Exclude<ClaimStatus, 'pending'>,
  by: string,
  now: string,
  wrongSince?: { version: number; at: string; authorId: string | null; sentence: string },
): Promise<boolean> {
  const res = wrongSince
    ? await db.exec(
        `UPDATE claim_change SET status = ?, classified_by = ?, classified_at = ?, wrong_since_version = ?, wrong_since_at = ?,
          wrong_since_author = ?, wrong_since_sentence = ? WHERE id = UNHEX(?) AND status = 'pending'`,
        [status, by, toSqlTime(now), wrongSince.version, toSqlTime(wrongSince.at), wrongSince.authorId, wrongSince.sentence, id],
      )
    : await db.exec(`UPDATE claim_change SET status = ?, classified_by = ?, classified_at = ? WHERE id = UNHEX(?) AND status = 'pending'`, [status, by, toSqlTime(now), id]);
  return res.affectedRows > 0;
}

/** Corrections that are still live, for check-claim. */
export async function listActiveCorrections(db: Db, limit = 500): Promise<Array<ClaimChange & { retractionId: string; correctedAt: string }>> {
  const rows = await db.query<ClaimRow & { retraction_id: string; corrected_at: unknown }>(
    `SELECT ${cols('c')}, HEX(r.id) AS retraction_id, r.corrected_at
     FROM retraction r JOIN claim_change c ON c.id = r.claim_change_id
     WHERE r.state <> 'closed' ORDER BY r.corrected_at DESC LIMIT ${Math.max(1, Math.min(limit, 1000))}`,
  );
  return rows.map((r) => ({ ...toClaim(r), retractionId: r.retraction_id, correctedAt: fromSqlTime(r.corrected_at) }));
}
