/** Every user-facing string, as listed in docs/COPY.md. */
import type { ExposureState, SendOutcome, Tier } from './types';

export const TIER: Record<Tier, string> = { exact: 'Exact match', probable: 'Likely match', possible: 'Possible match' };
export const TIER_HELP: Record<Tier, string> = {
  exact: 'Linked the article while it was wrong, or repeated its wrong sentence.',
  probable: 'Stated the wrong value about the same subject.',
  possible: 'Talked about the subject without the value. Decide whether it applies.',
};
export const STATE: Record<ExposureState, string> = {
  held: 'Needs a decision',
  drafted: 'Draft ready',
  approved: 'Approved',
  sending: 'Sending',
  sent: 'Sent',
  dismissed: 'Dismissed',
  failed: 'Not sent',
};
export const SEND_RESULT: Record<SendOutcome, string> = {
  sent: 'Sent to the customer.',
  already_sent: 'Already sent.',
  not_approved: 'Approve it first.',
  forbidden: 'You need to be a service desk agent on this project.',
  failed: 'Not sent. The draft is kept; approve it again to retry.',
  not_found: 'This request is no longer in the list.',
};

export const MSG = {
  approved: 'Approved. Ready to send.',
  dismissed: 'Dismissed.',
  draftSaved: 'Draft saved.',
  correctionStarted: 'Correction started. Finding affected requests.',
  policyChanged: 'Marked as a policy change. Nothing to correct.',
  ignored: 'Ignored.',
  settingsSaved: 'Settings saved.',
  backfillStarted: 'Backfill started.',
  noCorrections: "No corrections yet. When an editor marks a knowledge base fix as 'It was wrong', the affected requests show up here.",
  notConfigured: 'Choose the knowledge base spaces and service projects to watch in Retract settings.',
  notConfiguredAgent: 'Retract is not set up yet. Ask a Jira admin to choose the spaces and projects to watch.',
  panelEmpty: 'No outdated facts were found on this request.',
  bylineReading: 'Reading the latest version for changed facts.',
  bylineReadingSlow: 'Still reading this version. Close this and open it again in a minute.',
  bylineEmpty: 'No fact changes on this page yet.',
  bylineNotMonitored: 'Retract does not watch this space. A Jira admin can add it in Retract settings.',
  failed: "That did not work. Try again; if it keeps failing, check the app's logs.",
  forbidden: (need: string) => `You need to be a ${need} to do this.`,
  badDraft: 'Write a reply of up to 1,500 characters.',
  needsDraft: 'Write a reply before approving.',
  invalidState: 'Someone else changed this request. Refresh to see the latest.',
  restricted: 'You cannot view this article, so its text and history are hidden.',
};

export function dateLabel(iso: string): string {
  return new Date(iso).toLocaleDateString(undefined, { day: 'numeric', month: 'short', year: 'numeric' });
}

export function dateTimeLabel(iso: string): string {
  return new Date(iso).toLocaleString(undefined, { day: 'numeric', month: 'short', hour: 'numeric', minute: '2-digit' });
}

export function plural(n: number, one: string, many: string): string {
  return `${n} ${n === 1 ? one : many}`;
}

/** How long something lasted, in the largest unit that is not misleading. */
export function duration(ms: number): string {
  const minutes = Math.max(1, Math.round(ms / 60_000));
  if (minutes < 60) return plural(minutes, 'minute', 'minutes');
  const hours = Math.round(minutes / 60);
  return hours < 48 ? plural(hours, 'hour', 'hours') : plural(Math.round(hours / 24), 'day', 'days');
}
