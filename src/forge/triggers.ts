/**
 * Product event triggers and scheduled triggers. Triggers do no heavy work: they validate the
 * event, check opt-in, and enqueue a job so retries and time limits are handled by the queue.
 * Logs carry event types and outcomes only, never ids of customers or any text.
 */
import { loadSettings } from '../platform/settings';
import { handleJob } from '../services/dispatch';
import { jiraApp } from '../services/deps';
import { deps, ensureSchema } from './wiring';

type Json = Record<string, unknown>;
const obj = (v: unknown): Json => (v && typeof v === 'object' ? (v as Json) : {});
const str = (v: unknown): string | null => (typeof v === 'string' && v ? v : typeof v === 'number' ? String(v) : null);

/** avi:confluence:created:page / avi:confluence:updated:page */
export async function onPageEvent(event: Json): Promise<void> {
  const content = obj(event['content']);
  const pageId = str(content['id']);
  const spaceId = str(obj(content['space'])['id']);
  if (!pageId || content['type'] !== 'page') return;
  const settings = await loadSettings(deps.kv);
  if (spaceId && !settings.spaceIds.includes(spaceId)) return;
  await deps.enqueue([{ type: 'ingest', pageId }]);
  console.log(`page event queued (${String(event['eventType'])})`);
}

/** avi:jira:commented:issue (and comment updated/deleted): re-index that request. */
export async function onCommentEvent(event: Json): Promise<void> {
  const issue = obj(event['issue']);
  const issueKey = str(issue['key']);
  let issueId = str(issue['id']);
  const project = obj(obj(issue['fields'])['project']);
  let projectKey = str(project['key']) ?? (issueKey ? issueKey.replace(/-\d+$/, '') : null);
  let projectId = str(project['id']);
  if (!issueKey || !projectKey) return;
  const settings = await loadSettings(deps.kv);
  if (!settings.projectKeys.includes(projectKey)) return;
  if (!issueId || !projectId) {
    await ensureSchema();
    const found = (await jiraApp(deps).search(`key = "${issueKey}"`, null, 1)).issues[0];
    if (!found) return;
    issueId = found.id;
    projectId = found.projectId;
    projectKey = found.projectKey;
  }
  await deps.enqueue([{ type: 'index-issue', issueId, issueKey, projectId, projectKey }]);
}

/** avi:forge:installed:app / avi:forge:upgraded:app */
export async function onLifecycle(): Promise<void> {
  const applied = await ensureSchema();
  console.log(`migrations applied: ${applied.length}`);
}

export async function dailyMaintenance(): Promise<void> {
  await ensureSchema();
  console.log(await handleJob(deps, { type: 'retention' }));
}

export async function hourlyMaintenance(): Promise<void> {
  await ensureSchema();
  console.log(await handleJob(deps, { type: 'reconcile' }));
}
