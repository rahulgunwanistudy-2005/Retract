/**
 * Everything a service needs, injected. Production wiring is in `src/forge/wiring.ts`; tests use
 * TiDB plus a fake transport, so the services run unchanged against both.
 */
import type { Db } from '../db/db';
import { ConfluenceClient } from '../platform/confluence';
import type { Http } from '../platform/http';
import { JiraClient } from '../platform/jira';
import type { Kv } from '../platform/kv';
import { llmFor, type LlmApi, type ModelRole } from '../platform/llm';
import type { Publisher } from '../platform/realtime';
import { loadSettings, type Settings } from '../platform/settings';

export type JobEvent =
  | { type: 'ingest'; pageId: string }
  | { type: 'scan'; retractionId: string }
  | { type: 'index-issue'; issueId: string; issueKey: string; projectId: string; projectKey: string }
  | { type: 'backfill'; jobId: string }
  | { type: 'retention' }
  | { type: 'reconcile' };

export interface Deps {
  db: Db;
  kv: Kv;
  http: Http;
  llmApi: LlmApi | null;
  publish: Publisher;
  enqueue: (events: JobEvent[]) => Promise<void>;
  now: () => string;
}

export const confluenceApp = (d: Deps): ConfluenceClient => new ConfluenceClient(d.http, 'app');
export const confluenceUser = (d: Deps): ConfluenceClient => new ConfluenceClient(d.http, 'user');
export const jiraApp = (d: Deps): JiraClient => new JiraClient(d.http, 'app');
export const jiraUser = (d: Deps): JiraClient => new JiraClient(d.http, 'user');

export const settingsOf = (d: Deps): Promise<Settings> => loadSettings(d.kv);

export async function llmOf(d: Deps, s: Settings, role: ModelRole) {
  return d.llmApi ? llmFor(d.llmApi, d.kv, role, s.llmEnabled) : null;
}

/** Errors are logged by class and route only: no ids, no customer text. */
export function safeError(e: unknown): string {
  if (e instanceof Error) return `${e.name}: ${e.message}`.slice(0, 300);
  return 'unknown error';
}
