import type { Block } from '@retract/engine';
import { hash } from '@retract/engine';
import { fromSqlTime, toSqlTime, type Db } from './db';

export interface KbPage {
  pageId: string;
  spaceId: string;
  spaceKey: string;
  title: string;
  monitored: boolean;
  latestVersion: number;
  lastIngestedVersion: number;
  webUrl: string | null;
  updatedAt: string;
}

interface PageRow {
  page_id: string;
  space_id: string;
  space_key: string;
  title: string;
  monitored: number | boolean;
  latest_version: number;
  last_ingested_version: number;
  web_url: string | null;
  updated_at: unknown;
}

const toPage = (r: PageRow): KbPage => ({
  pageId: r.page_id,
  spaceId: r.space_id,
  spaceKey: r.space_key,
  title: r.title,
  monitored: Boolean(r.monitored),
  latestVersion: Number(r.latest_version),
  lastIngestedVersion: Number(r.last_ingested_version),
  webUrl: r.web_url,
  updatedAt: fromSqlTime(r.updated_at),
});

export async function upsertPage(db: Db, p: Omit<KbPage, 'lastIngestedVersion' | 'monitored'> & { monitored?: boolean }): Promise<void> {
  await db.exec(
    `INSERT INTO kb_page (page_id, space_id, space_key, title, monitored, latest_version, last_ingested_version, web_url, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?)
     ON DUPLICATE KEY UPDATE space_id = VALUES(space_id), space_key = VALUES(space_key), title = VALUES(title),
       latest_version = GREATEST(latest_version, VALUES(latest_version)), web_url = VALUES(web_url), updated_at = VALUES(updated_at)`,
    [p.pageId, p.spaceId, p.spaceKey, p.title, p.monitored ?? true, p.latestVersion, p.webUrl, toSqlTime(p.updatedAt)],
  );
}

export async function getPage(db: Db, pageId: string): Promise<KbPage | null> {
  const rows = await db.query<PageRow>('SELECT * FROM kb_page WHERE page_id = ?', [pageId]);
  return rows[0] ? toPage(rows[0]) : null;
}

export async function getPagesByIds(db: Db, ids: readonly string[]): Promise<KbPage[]> {
  if (ids.length === 0) return [];
  const rows = await db.query<PageRow>(`SELECT * FROM kb_page WHERE page_id IN (${ids.map(() => '?').join(', ')})`, ids);
  return rows.map(toPage);
}

/** Resolve a `display/SPACE/Title` link to a page id. */
export async function findPageByTitle(db: Db, spaceKey: string, title: string): Promise<KbPage | null> {
  const rows = await db.query<PageRow>('SELECT * FROM kb_page WHERE space_key = ? AND title = ? LIMIT 1', [spaceKey, title]);
  return rows[0] ? toPage(rows[0]) : null;
}

export async function markIngested(db: Db, pageId: string, version: number): Promise<void> {
  await db.exec('UPDATE kb_page SET last_ingested_version = GREATEST(last_ingested_version, ?) WHERE page_id = ?', [version, pageId]);
}

export async function countPages(db: Db): Promise<number> {
  const rows = await db.query<{ n: number }>('SELECT COUNT(*) AS n FROM kb_page WHERE monitored = TRUE');
  return Number(rows[0]?.n ?? 0);
}

// ---------------------------------------------------------------------------------------------
// Snapshots: a cache of normalised blocks per version so blame never refetches.

export interface Snapshot {
  pageId: string;
  version: number;
  authorId: string | null;
  createdAt: string;
  message: string | null;
  blocks: Block[];
}

export async function saveSnapshot(db: Db, s: Snapshot): Promise<void> {
  const json = JSON.stringify(s.blocks);
  await db.exec(
    `INSERT INTO page_snapshot (page_id, version, author_id, created_at, message, body_hash, blocks_json) VALUES (?, ?, ?, ?, ?, ?, ?)
     ON DUPLICATE KEY UPDATE blocks_json = VALUES(blocks_json), body_hash = VALUES(body_hash)`,
    [s.pageId, s.version, s.authorId, toSqlTime(s.createdAt), s.message?.slice(0, 512) ?? null, hash(json), json],
  );
}

export async function getSnapshot(db: Db, pageId: string, version: number): Promise<Snapshot | null> {
  const rows = await db.query<{ author_id: string | null; created_at: unknown; message: string | null; blocks_json: string }>(
    'SELECT author_id, created_at, message, blocks_json FROM page_snapshot WHERE page_id = ? AND version = ?',
    [pageId, version],
  );
  const r = rows[0];
  if (!r) return null;
  return { pageId, version, authorId: r.author_id, createdAt: fromSqlTime(r.created_at), message: r.message, blocks: JSON.parse(r.blocks_json) as Block[] };
}
