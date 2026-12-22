/** Paths to this app's own pages. The app id and environment are only known from the page context. */
import { view } from '@forge/bridge';

async function ids(): Promise<string | null> {
  const { localId, environmentId } = await view.getContext();
  const appId = /extension\/([0-9a-f-]{36})\//.exec(localId)?.[1];
  return appId ? `${appId}/${environmentId}` : null;
}

export async function settingsPath(): Promise<string | null> {
  const id = await ids();
  return id && `/jira/settings/apps/configure/${id}`;
}

export async function homePath(): Promise<string | null> {
  const id = await ids();
  return id && `/jira/apps/${id}`;
}
