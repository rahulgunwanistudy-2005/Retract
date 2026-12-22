/** One affected request: what the customer was told, the evidence, and the draft with its actions. */
import { useState } from 'react';
import Button from '@atlaskit/button/new';
import Lozenge, { type ThemeAppearance } from '@atlaskit/lozenge';
import TextArea from '@atlaskit/textarea';
import TextField from '@atlaskit/textfield';
import { Inline, Stack, Text } from '@atlaskit/primitives';
import { router } from '@forge/bridge';
import { call } from '../api';
import { MSG, SEND_RESULT, STATE, TIER, TIER_HELP, dateTimeLabel } from '../copy';
import type { DecisionOutcome, ExposureView, SendOutcome, Tier } from '../types';
import { Notice, type NoticeState } from './Notice';

const TIER_LOOK: Record<Tier, ThemeAppearance> = { exact: 'removed', probable: 'moved', possible: 'new' };
const STATE_LOOK: Record<ExposureView['state'], ThemeAppearance> = {
  held: 'new', drafted: 'default', approved: 'inprogress', sending: 'inprogress', sent: 'success', dismissed: 'default', failed: 'removed',
};
const EDITABLE = new Set<ExposureView['state']>(['held', 'drafted', 'failed']);

/** Mark the outdated value inside an evidence snippet. */
function Evidence({ text, highlight }: { text: string; highlight: string | null }) {
  if (!highlight) return <p className="rt-evidence">{text}</p>;
  const i = text.toLowerCase().indexOf(highlight.toLowerCase());
  if (i < 0) return <p className="rt-evidence">{text}</p>;
  return (
    <p className="rt-evidence">
      {text.slice(0, i)}
      <mark>{text.slice(i, i + highlight.length)}</mark>
      {text.slice(i + highlight.length)}
    </p>
  );
}

function decisionMessage(r: DecisionOutcome, ok: string): NoticeState {
  if (r.ok) return { kind: 'success', text: ok };
  return { kind: 'error', text: r.reason === 'bad_draft' ? MSG.badDraft : r.reason === 'needs_draft' ? MSG.needsDraft : MSG.invalidState };
}

export interface ExposureCardProps {
  exposure: ExposureView;
  oldValue: string | null;
  selected?: boolean;
  onChanged: () => void;
  showIssueLink?: boolean;
}

export function ExposureCard({ exposure: e, oldValue, selected, onChanged, showIssueLink = true }: ExposureCardProps) {
  const [editing, setEditing] = useState(false);
  const [text, setText] = useState('');
  const [dismissing, setDismissing] = useState(false);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState<string | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const editable = EDITABLE.has(e.state);
  const draft = editing ? text : (e.draft ?? '');
  const changed = draft.trim() !== (e.draft ?? '').trim();
  // The value as written is wrapped in qualifiers ("within 30 days"); highlight the core.
  const core = oldValue?.replace(/^(within|up to|at least|at most|about|around|over|under|max(imum)?|min(imum)?)\s+/i, '') ?? null;

  async function run<T>(label: string, key: string, payload: Record<string, unknown>, done: (data: T) => NoticeState) {
    setBusy(label);
    const r = await call<T>(key, payload);
    setBusy(null);
    if (r.ok) {
      const outcome = done(r.data);
      setNotice(outcome);
      if (outcome.kind === 'success') setEditing(false);
    } else setNotice({ kind: 'error', text: r.error === 'forbidden' ? MSG.forbidden(r.need) : MSG.failed });
    onChanged();
  }

  return (
    <div id={`exposure-${e.id}`} className="rt-card" aria-current={selected ? 'true' : undefined}>
      <Stack space="space.150">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          {showIssueLink ? (
            <button type="button" className="rt-link" onClick={() => void router.open({ target: 'issue', issueKey: e.issueKey })}>
              {e.issueKey}
            </button>
          ) : null}
          <Lozenge appearance={TIER_LOOK[e.tier]}>{TIER[e.tier]}</Lozenge>
          <Lozenge appearance={STATE_LOOK[e.state]}>{STATE[e.state]}</Lozenge>
          <Text color="color.text.subtle" size="small">
            Told {dateTimeLabel(e.toldAt)}
            {e.isPublic ? '' : ' (internal note)'}
          </Text>
        </Inline>
        <Text size="small" color="color.text.subtlest">{TIER_HELP[e.tier]}</Text>
        {e.evidence.map((s) => (
          <Evidence key={s.offset} text={s.text} highlight={core} />
        ))}
        {e.state === 'dismissed' ? <Text color="color.text.subtle">Dismissed: {e.dismissReason}</Text> : null}
        {e.state === 'sent' ? <Text color="color.text.subtle">Correction sent. Comment {e.sentCommentId}.</Text> : null}
        {e.state === 'failed' && e.error ? <Text color="color.text.danger">Not sent ({e.error}). The draft is kept; approve it again to retry.</Text> : null}
        {e.state !== 'sent' && e.state !== 'dismissed' ? (
          <Stack space="space.100">
            {editing ? (
              <TextArea
                aria-label={`Draft reply for ${e.issueKey}`}
                autoFocus
                value={text}
                minimumRows={8}
                maxHeight="60vh"
                placeholder="Write the correction the customer will receive."
                onChange={(ev) => setText(ev.currentTarget.value)}
              />
            ) : draft ? (
              <p className="rt-draft" aria-label={`Draft reply for ${e.issueKey}`} role="note">
                {draft}
              </p>
            ) : null}
            {e.draftSource && !changed ? (
              <Text size="small" color="color.text.subtlest">
                {e.draftSource === 'human' ? 'Edited by an agent.' : e.draftSource === 'llm' ? 'Drafted with Atlassian AI and checked against the article.' : 'Drafted from the article.'}
              </Text>
            ) : null}
            {dismissing ? (
              <Inline space="space.100" alignBlock="end">
                <div style={{ flex: 1 }}>
                  <TextField aria-label="Reason for dismissing" placeholder="Why this request does not need a correction" value={reason} onChange={(ev) => setReason(ev.currentTarget.value)} />
                </div>
                <Button appearance="warning" isLoading={busy === 'dismiss'} onClick={() => void run<DecisionOutcome>('dismiss', 'dismiss', { id: e.id, reason }, (r) => decisionMessage(r, MSG.dismissed))}>
                  Dismiss
                </Button>
                <Button appearance="subtle" onClick={() => setDismissing(false)}>Cancel</Button>
              </Inline>
            ) : (
              <Inline space="space.100" shouldWrap>
                {editable && draft.trim() ? (
                  <Button appearance="primary" isLoading={busy === 'approve'} onClick={() => void run<DecisionOutcome>('approve', 'approve', changed ? { id: e.id, draft } : { id: e.id }, (r) => decisionMessage(r, MSG.approved))}>
                    Approve
                  </Button>
                ) : null}
                {e.state === 'approved' ? (
                  <Button appearance="primary" isLoading={busy === 'send'} onClick={() => void run<Array<{ outcome: SendOutcome }>>('send', 'send', { ids: [e.id] }, (r) => ({ kind: r[0]?.outcome === 'sent' || r[0]?.outcome === 'already_sent' ? 'success' : 'error', text: SEND_RESULT[r[0]?.outcome ?? 'not_found'] }))}>
                    Send
                  </Button>
                ) : null}
                {editable && changed ? (
                  <Button isLoading={busy === 'save'} onClick={() => void run<DecisionOutcome>('save', 'editDraft', { id: e.id, draft }, (r) => decisionMessage(r, MSG.draftSaved))}>
                    Save draft
                  </Button>
                ) : null}
                {editable && !editing ? (
                  <Button
                    onClick={() => {
                      setText(e.draft ?? '');
                      setEditing(true);
                    }}
                  >
                    {e.draft ? 'Edit' : 'Write a correction'}
                  </Button>
                ) : null}
                {editing ? <Button appearance="subtle" onClick={() => setEditing(false)}>Cancel</Button> : null}
                <Button appearance="subtle" onClick={() => setDismissing(true)}>Dismiss</Button>
              </Inline>
            )}
          </Stack>
        ) : null}
        {notice ? <Notice {...notice} /> : null}
      </Stack>
    </div>
  );
}
