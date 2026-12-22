/** One entry point for every queued job, shared by the Forge consumer and the tests. */
import { ApiError } from '../platform/http';
import { backfillStep, indexIssue, purgeExpired } from './comments';
import { safeError, settingsOf, type Deps, type JobEvent } from './deps';
import { ingestPage } from './ingest';
import { reconcileSends } from './remediate';
import { scanRetraction } from './retractions';

export async function handleJob(d: Deps, e: JobEvent): Promise<string> {
  try {
    switch (e.type) {
      case 'ingest': {
        const r = await ingestPage(d, e.pageId);
        return `ingest ${r.status} claims=${r.claims}`;
      }
      case 'scan': {
        const r = await scanRetraction(d, e.retractionId);
        return r ? `scan candidates=${r.candidates} exact=${r.exact} probable=${r.probable} possible=${r.possible} draft=${r.draft}` : 'scan missing';
      }
      case 'index-issue': {
        const s = await settingsOf(d);
        if (!s.projectKeys.includes(e.projectKey)) return 'index skipped: project not opted in';
        const r = await indexIssue(d, { issueId: e.issueId, issueKey: e.issueKey, projectId: e.projectId });
        return `index indexed=${r.indexed} unchanged=${r.unchanged} removed=${r.removed}`;
      }
      case 'backfill':
        return `backfill more=${await backfillStep(d, e.jobId)}`;
      case 'retention':
        return `retention purged=${await purgeExpired(d)}`;
      case 'reconcile': {
        const r = await reconcileSends(d);
        return `reconcile settled=${r.settled} reopened=${r.reopened}`;
      }
    }
  } catch (err) {
    // Rate limits and server errors propagate so the queue redelivers the job with backoff.
    // Every job is idempotent (inserts are keyed, scans upsert), so a redelivery is safe.
    if (isTransient(err)) throw err;
    // Logged by the caller with the job type only; the message carries no customer text.
    return `${e.type} failed: ${safeError(err)}`;
  }
}

export function isTransient(err: unknown): boolean {
  return err instanceof ApiError && (err.status === 429 || err.status >= 500);
}
