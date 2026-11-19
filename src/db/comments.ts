/**
 * The comment index: comment_doc (metadata + evidence snippets), comment_link, comment_value,
 * comment_term (inverted index) and term_stat/corpus_stat (BM25 statistics).
 *
 * Forge SQL has no multi-statement transactions, so writes are ordered so that a crash leaves at
 * worst slightly stale statistics, which `rebuildStats` (run after the daily retention purge) repairs.
 */
import type { AuthorKind, CandidateComment, CorpusStats, LinkKind, ParsedLink, ValueOptions } from '@retract/engine';
import { extractValues } from '@retract/engine';
import { chunk, fromSqlTime, placeholders, toSqlTime, type Db } from './db';

export interface CommentIndexRow {
  commentId: string;
  issueId: string;
  issueKey: string;
  projectId: string;
  createdAt: string;
  authorId: string | null;
  authorKind: AuthorKind;
  isPublic: boolean;
  snippets: Array<{ text: string; offset: number }> | null;
  bodyHash: string;
  links: Array<{ pageId: string; kind: LinkKind }>;
  values: Array<{ key: string; kind: string; raw: string; offset: number }>;
  terms: ReadonlyMap<string, number>;
  termCount: number;
}

export type IndexOutcome = 'inserted' | 'updated' | 'unchanged';

export async function indexCommentRow(db: Db, c: CommentIndexRow, now: string): Promise<IndexOutcome> {
  const existing = await db.query<{ body_hash: string; is_public: number | boolean; author_kind: string }>(
    'SELECT body_hash, is_public, author_kind FROM comment_doc WHERE comment_id = ?',
    [c.commentId],
  );
  const prev = existing[0];
  if (prev && prev.body_hash === c.bodyHash && Boolean(prev.is_public) === c.isPublic && prev.author_kind === c.authorKind) {
    await db.exec('UPDATE comment_doc SET indexed_at = ? WHERE comment_id = ?', [toSqlTime(now), c.commentId]);
    return 'unchanged';
  }
  if (prev) await removeChildren(db, c.commentId);

  await db.exec(
    `INSERT INTO comment_doc (comment_id, issue_id, issue_key, project_id, created_at, author_id, author_kind, is_public, snippet_json, term_count, body_hash, indexed_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE author_kind = VALUES(author_kind), is_public = VALUES(is_public), snippet_json = VALUES(snippet_json),
       term_count = VALUES(term_count), body_hash = VALUES(body_hash), indexed_at = VALUES(indexed_at)`,
    [c.commentId, c.issueId, c.issueKey, c.projectId, toSqlTime(c.createdAt), c.authorId, c.authorKind, c.isPublic, c.snippets ? JSON.stringify(c.snippets) : null, c.termCount, c.bodyHash, toSqlTime(now)],
  );
  const at = toSqlTime(c.createdAt);
  const links = dedupeBy(c.links, (l) => l.pageId);
  if (links.length) {
    await db.exec(
      `INSERT IGNORE INTO comment_link (comment_id, page_id, link_kind, created_at) VALUES ${links.map(() => '(?, ?, ?, ?)').join(', ')}`,
      links.flatMap((l) => [c.commentId, l.pageId, l.kind, at]),
    );
  }
  const values = dedupeBy(c.values, (v) => `${v.key}@${v.offset}`);
  for (const part of chunk(values, 200)) {
    await db.exec(
      `INSERT IGNORE INTO comment_value (comment_id, value_key, value_kind, raw, char_offset, created_at) VALUES ${part.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`,
      part.flatMap((v) => [c.commentId, v.key.slice(0, 255), v.kind, v.raw.slice(0, 255), v.offset, at]),
    );
  }
  const terms = [...c.terms.entries()].filter(([t]) => t.length <= 64);
  for (const part of chunk(terms, 300)) {
    await db.exec(
      `INSERT IGNORE INTO comment_term (term, comment_id, tf, created_at) VALUES ${part.map(() => '(?, ?, ?, ?)').join(', ')}`,
      part.flatMap(([t, tf]) => [t, c.commentId, Math.min(tf, 32767), at]),
    );
    await db.exec(`INSERT INTO term_stat (term, df) VALUES ${part.map(() => '(?, 1)').join(', ')} ON DUPLICATE KEY UPDATE df = df + 1`, part.map(([t]) => t));
  }
  await db.exec('INSERT INTO corpus_stat (id, doc_count, total_terms) VALUES (1, 1, ?) ON DUPLICATE KEY UPDATE doc_count = doc_count + 1, total_terms = total_terms + VALUES(total_terms)', [c.termCount]);
  return prev ? 'updated' : 'inserted';
}

/**
 * Insert comments that are not in the index yet, in a fixed number of multi-row statements per
 * batch instead of six per comment. The caller guarantees none of the ids exist (backfill and
 * `indexIssue` check first); a duplicate is ignored rather than double-counted in the stats.
 */
export async function insertNewComments(db: Db, rows: readonly CommentIndexRow[], now: string): Promise<number> {
  let inserted = 0;
  for (const part of chunk(rows, 50)) {
    const res = await db.exec(
      `INSERT IGNORE INTO comment_doc (comment_id, issue_id, issue_key, project_id, created_at, author_id, author_kind, is_public, snippet_json, term_count, body_hash, indexed_at)
       VALUES ${part.map(() => '(?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)').join(', ')}`,
      part.flatMap((c) => [c.commentId, c.issueId, c.issueKey, c.projectId, toSqlTime(c.createdAt), c.authorId, c.authorKind, c.isPublic, c.snippets ? JSON.stringify(c.snippets) : null, c.termCount, c.bodyHash, toSqlTime(now)]),
    );
    if (res.affectedRows !== part.length) {
      // Someone indexed one of these concurrently: fall back to the per-comment path for the batch.
      const present = new Set((await db.query<{ comment_id: string }>(`SELECT comment_id FROM comment_doc WHERE comment_id IN (${placeholders(part.length)})`, part.map((c) => c.commentId))).map((r) => r.comment_id));
      for (const c of part) if (!present.has(c.commentId)) await indexCommentRow(db, c, now);
      continue;
    }
    const links = part.flatMap((c) => dedupeBy(c.links, (l) => l.pageId).map((l) => [c.commentId, l.pageId, l.kind, toSqlTime(c.createdAt)]));
    for (const p of chunk(links, 200)) await db.exec(`INSERT IGNORE INTO comment_link (comment_id, page_id, link_kind, created_at) VALUES ${p.map(() => '(?, ?, ?, ?)').join(', ')}`, p.flat());
    const values = part.flatMap((c) => dedupeBy(c.values, (v) => `${v.key}@${v.offset}`).map((v) => [c.commentId, v.key.slice(0, 255), v.kind, v.raw.slice(0, 255), v.offset, toSqlTime(c.createdAt)]));
    for (const p of chunk(values, 200)) await db.exec(`INSERT IGNORE INTO comment_value (comment_id, value_key, value_kind, raw, char_offset, created_at) VALUES ${p.map(() => '(?, ?, ?, ?, ?, ?)').join(', ')}`, p.flat());
    const terms = part.flatMap((c) => [...c.terms.entries()].filter(([t]) => t.length <= 64).map(([t, tf]) => [t, c.commentId, Math.min(tf, 32767), toSqlTime(c.createdAt)] as const));
    for (const p of chunk(terms, 500)) await db.exec(`INSERT IGNORE INTO comment_term (term, comment_id, tf, created_at) VALUES ${p.map(() => '(?, ?, ?, ?)').join(', ')}`, p.flat());
    const df = new Map<string, number>();
    for (const [t] of terms) df.set(t, (df.get(t) ?? 0) + 1);
    for (const p of chunk([...df], 500)) {
      await db.exec(`INSERT INTO term_stat (term, df) VALUES ${p.map(() => '(?, ?)').join(', ')} ON DUPLICATE KEY UPDATE df = df + VALUES(df)`, p.flat());
    }
    const total = part.reduce((n, c) => n + c.termCount, 0);
    await db.exec('INSERT INTO corpus_stat (id, doc_count, total_terms) VALUES (1, ?, ?) ON DUPLICATE KEY UPDATE doc_count = doc_count + VALUES(doc_count), total_terms = total_terms + VALUES(total_terms)', [part.length, total]);
    inserted += part.length;
  }
  return inserted;
}

/** Remove a comment entirely (deleted in Jira, or purged by retention). */
export async function removeComment(db: Db, commentId: string): Promise<void> {
  await removeChildren(db, commentId);
  await db.exec('DELETE FROM comment_doc WHERE comment_id = ?', [commentId]);
}

async function removeChildren(db: Db, commentId: string): Promise<void> {
  const terms = await db.query<{ term: string }>('SELECT term FROM comment_term WHERE comment_id = ?', [commentId]);
  const doc = await db.query<{ term_count: number }>('SELECT term_count FROM comment_doc WHERE comment_id = ?', [commentId]);
  for (const part of chunk(terms.map((t) => t.term), 300)) {
    await db.exec(`UPDATE term_stat SET df = GREATEST(df - 1, 0) WHERE term IN (${placeholders(part.length)})`, part);
  }
  await db.exec('DELETE FROM comment_term WHERE comment_id = ?', [commentId]);
  await db.exec('DELETE FROM comment_value WHERE comment_id = ?', [commentId]);
  await db.exec('DELETE FROM comment_link WHERE comment_id = ?', [commentId]);
  if (doc[0]) {
    await db.exec('UPDATE corpus_stat SET doc_count = GREATEST(doc_count - 1, 0), total_terms = GREATEST(total_terms - ?, 0) WHERE id = 1', [Number(doc[0].term_count)]);
  }
}

function dedupeBy<T>(xs: readonly T[], key: (x: T) => string): T[] {
  const seen = new Set<string>();
  return xs.filter((x) => (seen.has(key(x)) ? false : (seen.add(key(x)), true)));
}

/** Recompute term_stat and corpus_stat from comment_term/comment_doc. Two statements each. */
export async function rebuildStats(db: Db): Promise<void> {
  await db.exec('DELETE FROM term_stat');
  await db.exec('INSERT INTO term_stat (term, df) SELECT term, COUNT(*) FROM comment_term GROUP BY term');
  await db.exec(
    'INSERT INTO corpus_stat (id, doc_count, total_terms) SELECT 1, COUNT(*), COALESCE(SUM(term_count), 0) FROM comment_doc ON DUPLICATE KEY UPDATE doc_count = VALUES(doc_count), total_terms = VALUES(total_terms)',
  );
}

// ---------------------------------------------------------------------------------------------
// Candidate generation: three indexed lookups, never an unbounded scan (engine/src/match.ts).

export interface Window {
  start: string;
  end: string | null;
}

const FAR_FUTURE = '9999-12-31 00:00:00.000';

export async function candidateIdsByLink(db: Db, pageId: string, w: Window, cap: number): Promise<string[]> {
  const rows = await db.query<{ comment_id: string }>(
    `SELECT comment_id FROM comment_link WHERE page_id = ? AND created_at >= ? AND created_at < ? ORDER BY created_at LIMIT ${cap | 0}`,
    [pageId, toSqlTime(w.start), w.end ? toSqlTime(w.end) : FAR_FUTURE],
  );
  return rows.map((r) => r.comment_id);
}

export async function candidateIdsByValue(db: Db, valueKey: string, w: Window, cap: number): Promise<string[]> {
  const rows = await db.query<{ comment_id: string }>(
    `SELECT DISTINCT comment_id FROM comment_value WHERE value_key = ? AND created_at >= ? AND created_at < ? LIMIT ${cap | 0}`,
    [valueKey, toSqlTime(w.start), w.end ? toSqlTime(w.end) : FAR_FUTURE],
  );
  return rows.map((r) => r.comment_id);
}

export async function candidateIdsByTerms(db: Db, terms: readonly string[], w: Window, cap: number): Promise<string[]> {
  if (terms.length === 0) return [];
  const rows = await db.query<{ comment_id: string }>(
    `SELECT DISTINCT comment_id FROM comment_term WHERE term IN (${placeholders(terms.length)}) AND created_at >= ? AND created_at < ? LIMIT ${cap | 0}`,
    [...terms, toSqlTime(w.start), w.end ? toSqlTime(w.end) : FAR_FUTURE],
  );
  return rows.map((r) => r.comment_id);
}

export interface LoadedCandidate extends CandidateComment {
  commentId: string;
  issueKey: string;
  snippets: Array<{ text: string; offset: number }>;
}

/** Load the rows needed to score candidates. Values are re-read from evidence snippets for proximity. */
export async function loadCandidates(db: Db, ids: readonly string[], subjectTerms: readonly string[], values: ValueOptions): Promise<LoadedCandidate[]> {
  const out: LoadedCandidate[] = [];
  for (const part of chunk(ids, 1000)) {
    // Independent reads: on Forge SQL each is its own request, so issue them together.
    const [docs, links, tfs] = await Promise.all([
      db.query<{ comment_id: string; issue_key: string; created_at: unknown; author_kind: AuthorKind; is_public: number | boolean; snippet_json: string | null; term_count: number }>(
        `SELECT comment_id, issue_key, created_at, author_kind, is_public, snippet_json, term_count FROM comment_doc WHERE comment_id IN (${placeholders(part.length)})`,
        part,
      ),
      db.query<{ comment_id: string; page_id: string; link_kind: LinkKind }>(`SELECT comment_id, page_id, link_kind FROM comment_link WHERE comment_id IN (${placeholders(part.length)})`, part),
      subjectTerms.length
        ? db.query<{ comment_id: string; term: string; tf: number }>(
            `SELECT comment_id, term, tf FROM comment_term WHERE term IN (${placeholders(subjectTerms.length)}) AND comment_id IN (${placeholders(part.length)})`,
            [...subjectTerms, ...part],
          )
        : Promise.resolve([] as Array<{ comment_id: string; term: string; tf: number }>),
    ]);
    const linksOf = groupBy(links, (l) => l.comment_id);
    const tfsOf = groupBy(tfs, (t) => t.comment_id);
    for (const d of docs) {
      const snippets = d.snippet_json ? (JSON.parse(d.snippet_json) as Array<{ text: string; offset: number }>) : [];
      const text = snippets.map((s) => s.text).join(' ... ');
      const parsedLinks: ParsedLink[] = (linksOf.get(d.comment_id) ?? []).map((l) => ({ url: '', host: '', kind: l.link_kind, pageId: l.page_id, spaceKey: null, title: null }));
      out.push({
        commentId: d.comment_id,
        issueKey: d.issue_key,
        createdAt: fromSqlTime(d.created_at),
        authorKind: d.author_kind,
        isPublic: Boolean(d.is_public),
        text,
        snippets,
        links: parsedLinks,
        values: extractValues(text, values),
        terms: new Map((tfsOf.get(d.comment_id) ?? []).map((t) => [t.term, Number(t.tf)])),
        termCount: Number(d.term_count),
      });
    }
  }
  return out;
}

function groupBy<T>(xs: readonly T[], key: (x: T) => string): Map<string, T[]> {
  const m = new Map<string, T[]>();
  for (const x of xs) {
    const k = key(x);
    const list = m.get(k);
    if (list) list.push(x);
    else m.set(k, [x]);
  }
  return m;
}

export async function corpusStats(db: Db, terms: readonly string[]): Promise<CorpusStats> {
  const totals = await db.query<{ doc_count: number; total_terms: number }>('SELECT doc_count, total_terms FROM corpus_stat WHERE id = 1');
  const df = terms.length ? await db.query<{ term: string; df: number }>(`SELECT term, df FROM term_stat WHERE term IN (${placeholders(terms.length)})`, terms) : [];
  const n = Number(totals[0]?.doc_count ?? 0);
  const dfMap = new Map(df.map((r) => [r.term, Number(r.df)]));
  return { docCount: n, avgDocLength: n ? Number(totals[0]?.total_terms ?? 0) / n : 0, df: (t) => dfMap.get(t) ?? 0 };
}

export async function indexSummary(db: Db): Promise<{ comments: number; lastIndexedAt: string | null }> {
  const rows = await db.query<{ n: number; last: unknown }>('SELECT COUNT(*) AS n, MAX(indexed_at) AS last FROM comment_doc');
  return { comments: Number(rows[0]?.n ?? 0), lastIndexedAt: rows[0]?.last ? fromSqlTime(rows[0].last) : null };
}

/** Retention: purge comments created before the cutoff, oldest first, in bounded batches. */
export async function commentsOlderThan(db: Db, cutoff: string, limit: number): Promise<string[]> {
  const rows = await db.query<{ comment_id: string }>(`SELECT comment_id FROM comment_doc WHERE created_at < ? ORDER BY created_at LIMIT ${limit | 0}`, [toSqlTime(cutoff)]);
  return rows.map((r) => r.comment_id);
}

export async function commentIdsForIssue(db: Db, issueId: string): Promise<string[]> {
  const rows = await db.query<{ comment_id: string }>('SELECT comment_id FROM comment_doc WHERE issue_id = ?', [issueId]);
  return rows.map((r) => r.comment_id);
}
