/**
 * Every resolver and action checks the caller here, using the caller's own Jira permissions
 * (asUser). Inputs from Rovo are LLM-derived and never decide authorisation.
 *
 * - Review and send on an exposure: Service Desk agent on that request's project, or Jira admin.
 * - Settings, backfill, seeding: Jira admin.
 * - Classifying a claim: the user can view the page in Confluence (asUser) and is an agent or admin.
 * Permission keys ADMINISTER (global) and SERVICEDESK_AGENT (project) via /rest/api/3/mypermissions.
 */
import type { JiraClient } from '../platform/jira';
import type { ConfluenceClient } from '../platform/confluence';

export class Forbidden extends Error {
  constructor(readonly need: string) {
    super(`forbidden: ${need}`);
    this.name = 'Forbidden';
  }
}

export async function isJiraAdmin(jira: JiraClient): Promise<boolean> {
  return (await jira.myPermissions(['ADMINISTER'])).ADMINISTER === true;
}

export async function isAgentFor(jira: JiraClient, scope: { issueKey?: string; projectKey?: string }): Promise<boolean> {
  const p = await jira.myPermissions(['SERVICEDESK_AGENT', 'ADMINISTER'], scope);
  return p.SERVICEDESK_AGENT === true || p.ADMINISTER === true;
}

/** Agent in at least one service desk project, for site-wide read views. */
export async function isAnyAgent(jira: JiraClient): Promise<boolean> {
  const p = await jira.myPermissions(['SERVICEDESK_AGENT', 'ADMINISTER']);
  return p.SERVICEDESK_AGENT === true || p.ADMINISTER === true;
}

export async function requireAdmin(jira: JiraClient): Promise<void> {
  if (!(await isJiraAdmin(jira))) throw new Forbidden('Jira administrator');
}

export async function requireAgentFor(jira: JiraClient, scope: { issueKey?: string; projectKey?: string }): Promise<void> {
  if (!(await isAgentFor(jira, scope))) throw new Forbidden('Service Desk agent on this project');
}

export async function requireAnyAgent(jira: JiraClient): Promise<void> {
  if (!(await isAnyAgent(jira))) throw new Forbidden('Service Desk agent');
}

export async function canViewPage(confluence: ConfluenceClient, pageId: string): Promise<boolean> {
  return (await confluence.getPage(pageId)) !== null;
}
