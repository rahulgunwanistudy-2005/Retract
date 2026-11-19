/**
 * Progress events for the UI. Payloads carry ids and counts only, never customer text.
 * Subscribing from a jira:globalPage is probe 8; the UI also polls, so a missed event only
 * delays a refresh.
 */
export interface ProgressEvent extends Record<string, unknown> {
  kind: 'scan' | 'backfill' | 'send' | 'seed';
  id: string;
  done: number;
  total: number | null;
  state: 'running' | 'done' | 'failed';
}

export type Publisher = (channel: string, event: ProgressEvent) => Promise<void>;

export const CHANNEL = 'retract-progress';

export const nullPublisher: Publisher = async () => undefined;
