/**
 * Repository tests run against a real TiDB (the engine behind Forge SQL) in Docker:
 *   docker run -d --name retract-tidb -p 4000:4000 pingcap/tidb:v8.5.1
 * Each test file gets its own database with the production DDL applied.
 */
import { createConnection, type Connection } from 'mysql2/promise';
import type { Db } from '../../src/db/db';
import { MIGRATIONS } from '../../src/db/schema';

export interface TestDb extends Db {
  close(): Promise<void>;
  name: string;
}

export async function tidbAvailable(): Promise<boolean> {
  try {
    const c = await createConnection({ host: '127.0.0.1', port: Number(process.env['TIDB_PORT'] ?? 4000), user: 'root', connectTimeout: 1500 });
    await c.end();
    return true;
  } catch {
    return false;
  }
}

export async function freshDb(): Promise<TestDb> {
  const name = `retract_t_${Date.now().toString(36)}_${Math.random().toString(36).slice(2, 8)}`;
  const admin = await createConnection({ host: '127.0.0.1', port: Number(process.env['TIDB_PORT'] ?? 4000), user: 'root' });
  await admin.query(`CREATE DATABASE ${name}`);
  await admin.end();
  const conn: Connection = await createConnection({ host: '127.0.0.1', port: Number(process.env['TIDB_PORT'] ?? 4000), user: 'root', database: name, dateStrings: true, timezone: 'Z' });
  for (const [, ddl] of MIGRATIONS) await conn.query(ddl);
  const norm = (ps: readonly unknown[]): unknown[] => ps.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p === undefined ? null : p));
  return {
    name,
    async query<T>(q: string, params: readonly unknown[] = []) {
      const [rows] = await conn.query(q, norm(params));
      return rows as T[];
    },
    async exec(q: string, params: readonly unknown[] = []) {
      const [res] = await conn.query(q, norm(params));
      return { affectedRows: Number((res as { affectedRows?: number }).affectedRows ?? 0) };
    },
    async close() {
      await conn.query(`DROP DATABASE ${name}`);
      await conn.end();
    },
  };
}
