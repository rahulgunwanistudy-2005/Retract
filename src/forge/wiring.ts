/** Production Deps: Forge SQL, KVS, product REST, LLMs, realtime and the job queue. */
import { Queue } from '@forge/events';
import { chat, list } from '@forge/llm';
import { forgeDb, runMigrations } from '../db/forge-db';
import { forgeTransport } from '../platform/forge-http';
import { forgeKv } from '../platform/forge-kv';
import { forgePublisher } from '../platform/forge-realtime';
import { Http } from '../platform/http';
import { ConfluenceClient } from '../platform/confluence';
import { JiraClient } from '../platform/jira';
import type { LlmApi } from '../platform/llm';
import type { Deps, JobEvent } from '../services/deps';
import type { Caller } from '../services/api';

export const QUEUE_KEY = 'retract-jobs';
const queue = new Queue({ key: QUEUE_KEY });

const llmApi: LlmApi = {
  list: async () => list(),
  chat: async (prompt) => (await chat(prompt)) as Awaited<ReturnType<LlmApi['chat']>>,
};

const http = new Http(forgeTransport);

export const deps: Deps = {
  db: forgeDb,
  kv: forgeKv,
  http,
  llmApi,
  publish: forgePublisher,
  // At most 50 events per push (Async Events API limit).
  enqueue: async (events: JobEvent[]) => {
    for (let i = 0; i < events.length; i += 50) await queue.push(events.slice(i, i + 50).map((body) => ({ body: body as unknown as Record<string, unknown> })));
  },
  now: () => new Date().toISOString(),
};

export function callerFor(accountId: string | undefined): Caller {
  if (!accountId) throw new Error('no user context');
  return { accountId, jira: new JiraClient(http, 'user'), confluence: new ConfluenceClient(http, 'user') };
}

let migrated: Promise<string[]> | null = null;

/** Apply pending migrations once per runtime instance (the runner itself is idempotent). */
export function ensureSchema(): Promise<string[]> {
  if (!migrated) {
    migrated = runMigrations().catch((e: unknown) => {
      migrated = null;
      throw e;
    });
  }
  return migrated;
}
