/** Queue consumer for every background job. */
import type { AsyncEvent } from '@forge/events';
import type { JobEvent } from '../services/deps';
import { handleJob } from '../services/dispatch';
import { deps, ensureSchema } from './wiring';

const TYPES = new Set(['ingest', 'scan', 'index-issue', 'backfill', 'retention', 'reconcile']);

/** Transient API errors are rethrown by handleJob, so the queue redelivers with backoff. */
export async function onJob(event: AsyncEvent): Promise<void> {
  const body = event.body as Partial<JobEvent>;
  if (!body || typeof body.type !== 'string' || !TYPES.has(body.type)) return;
  await ensureSchema();
  console.log(await handleJob(deps, body as JobEvent));
}
