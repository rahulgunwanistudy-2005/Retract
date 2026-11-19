/**
 * The database seam. Production uses Forge SQL (src/db/forge-db.ts); tests use a TiDB container
 * through mysql2 (test/helpers/tidb.ts). Repositories only see this interface.
 *
 * Forge SQL runs one statement per query, so every repository call is one statement.
 */
export interface Db {
  query<T>(sql: string, params?: readonly unknown[]): Promise<T[]>;
  exec(sql: string, params?: readonly unknown[]): Promise<{ affectedRows: number }>;
}

/** SQL DATETIME(3) literal in UTC. */
export function toSqlTime(iso: string | number | Date): string {
  const d = iso instanceof Date ? iso : new Date(iso);
  return d.toISOString().replace('T', ' ').replace('Z', '');
}

/** DATETIME(3) value read back (mysql2 returns Date or string depending on config; Forge returns string). */
export function fromSqlTime(v: unknown): string {
  if (v instanceof Date) return v.toISOString();
  const s = String(v);
  return s.includes('T') ? new Date(s).toISOString() : new Date(`${s.replace(' ', 'T')}Z`).toISOString();
}

/** UUIDs are stored as BINARY(16). We pass and read them as 32-char hex via UNHEX()/HEX(). */
export function newId(): string {
  return crypto.randomUUID().replace(/-/g, '').toUpperCase();
}

/** `?, ?, ?` for n params. */
export function placeholders(n: number): string {
  return Array.from({ length: n }, () => '?').join(', ');
}

/** Split rows into batches that keep each statement well under the 1 MiB request limit. */
export function chunk<T>(rows: readonly T[], size: number): T[][] {
  const out: T[][] = [];
  for (let i = 0; i < rows.length; i += size) out.push(rows.slice(i, i + size));
  return out;
}
