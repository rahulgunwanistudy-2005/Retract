/** Forge SQL implementation of the Db seam, plus the migration entry point. */
import { migrationRunner, sql } from '@forge/sql';
import type { Db } from './db';
import { MIGRATIONS } from './schema';

const bind = (params: readonly unknown[]): unknown[] => params.map((p) => (typeof p === 'boolean' ? (p ? 1 : 0) : p));

export const forgeDb: Db = {
  async query<T>(query: string, params: readonly unknown[] = []): Promise<T[]> {
    const res = await sql.prepare<T>(query).bindParams(...bind(params)).execute();
    return res.rows as T[];
  },
  async exec(query: string, params: readonly unknown[] = []): Promise<{ affectedRows: number }> {
    const res = await sql.prepare<{ affectedRows: number }>(query).bindParams(...bind(params)).execute();
    const rows = res.rows as unknown as { affectedRows?: number };
    return { affectedRows: Number(rows.affectedRows ?? 0) };
  },
};

/** Idempotent: the runner records applied migrations and skips them. Returns names applied now. */
export async function runMigrations(): Promise<string[]> {
  let runner = migrationRunner;
  for (const [name, ddl] of MIGRATIONS) runner = runner.enqueue(name, ddl);
  return runner.run();
}
