/** Confluence byline popup: the editor says whether each changed fact was wrong or the policy changed. */
import { useEffect, useState } from 'react';
import Button from '@atlaskit/button/new';
import Lozenge from '@atlaskit/lozenge';
import Spinner from '@atlaskit/spinner';
import { Inline, Stack, Text } from '@atlaskit/primitives';
import { router } from '@forge/bridge';
import { call } from '../api';
import { MSG, dateLabel } from '../copy';
import { homePath } from '../links';
import { useResolver } from '../hooks';
import type { PageClaim, PageClaims } from '../types';
import { Failure, Loading } from '../components/States';
import { Notice, type NoticeState } from '../components/Notice';

type Decision = 'correction' | 'change' | 'ignored';
type ClassifyResult = { ok: true; status: Decision; retractionId: string | null } | { ok: false; reason: 'not_found' | 'already_classified' | 'bad_version' };

const DONE: Record<Exclude<PageClaim['status'], 'pending'>, string> = { correction: 'It was wrong', change: 'The policy changed', ignored: 'Not a fact' };
const RESULT: Record<Decision, string> = { correction: MSG.correctionStarted, change: MSG.policyChanged, ignored: MSG.ignored };

async function openAffected(): Promise<void> {
  const to = await homePath();
  if (to) await router.open(to);
}

function Claim({ c, canEdit, onDone }: { c: PageClaim; canEdit: boolean; onDone: () => void }) {
  const [busy, setBusy] = useState<Decision | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);

  async function decide(decision: Decision) {
    setBusy(decision);
    const r = await call<ClassifyResult>('classify', { claimId: c.id, decision });
    setBusy(null);
    if (!r.ok) setNotice({ kind: 'error', text: r.error === 'forbidden' ? MSG.forbidden(r.need) : MSG.failed });
    else if (!r.data.ok) setNotice({ kind: 'error', text: r.data.reason === 'already_classified' ? 'Someone already decided this one.' : MSG.failed });
    else setNotice({ kind: 'success', text: RESULT[decision] });
    onDone();
  }

  return (
    <div className="rt-claim">
      <Stack space="space.100">
        <Text weight="semibold">{c.subject.charAt(0).toUpperCase() + c.subject.slice(1)}</Text>
        <p className="rt-diff" style={{ margin: 0 }}>
          <del>{c.oldValue ?? c.oldSentence}</del> <ins>{c.newValue ?? c.newSentence ?? 'removed'}</ins>
        </p>
        <Text size="small" color="color.text.subtlest">
          Changed in version {c.toVersion}
          {c.wrongSince ? `. First published in version ${c.wrongSince.version} on ${dateLabel(c.wrongSince.at)}` : ''}
          {c.suggestionReason ? `. ${c.suggestionReason}` : ''}
        </Text>
        {c.status === 'pending' ? (
          canEdit ? (
            <Inline space="space.100" shouldWrap>
              <Button appearance={c.suggestion === 'correction' ? 'primary' : 'default'} isLoading={busy === 'correction'} onClick={() => void decide('correction')}>
                It was wrong
              </Button>
              <Button appearance={c.suggestion === 'change' ? 'primary' : 'default'} isLoading={busy === 'change'} onClick={() => void decide('change')}>
                The policy changed
              </Button>
              <Button appearance="subtle" isLoading={busy === 'ignored'} onClick={() => void decide('ignored')}>
                Not a fact
              </Button>
            </Inline>
          ) : (
            <Text size="small" color="color.text.subtle">An editor of this page can decide.</Text>
          )
        ) : (
          <Inline space="space.100" alignBlock="center">
            <Lozenge appearance={c.status === 'correction' ? 'removed' : 'default'}>{DONE[c.status]}</Lozenge>
            {c.status === 'correction' ? (
              <Button appearance="subtle" spacing="compact" onClick={() => void openAffected()}>
                See affected requests
              </Button>
            ) : null}
          </Inline>
        )}
        {notice ? <Notice {...notice} /> : null}
      </Stack>
    </div>
  );
}

const POLL_MS = 2000;
const POLL_LIMIT = 20;

export function Byline() {
  const { result, reload } = useResolver<PageClaims>('pageClaims');
  const [polled, setPolled] = useState<PageClaims | null>(null);
  const [polls, setPolls] = useState(0);
  const data = polled ?? (result?.ok ? result.data : null);
  const reading = data?.reading ?? false;

  useEffect(() => {
    if (!reading || polls >= POLL_LIMIT) return;
    const t = setTimeout(async () => {
      const r = await call<PageClaims>('pageClaims', { polling: true });
      if (r.ok) setPolled(r.data);
      setPolls((n) => n + 1);
    }, POLL_MS);
    return () => clearTimeout(t);
  }, [reading, polls]);

  if (!result) return <Loading label="Loading fact changes" />;
  if (!result.ok) return <Failure result={result} />;
  const { monitored, canEdit, claims } = data!;

  async function refresh() {
    setPolled(null);
    await reload();
  }

  return (
    <main style={{ padding: 16, maxWidth: 520 }}>
      {reading ? (
        <div role="status">
          <Inline space="space.100" alignBlock="center">
            {polls < POLL_LIMIT ? <Spinner size="small" /> : null}
            <Text color="color.text.subtle">{polls < POLL_LIMIT ? MSG.bylineReading : MSG.bylineReadingSlow}</Text>
          </Inline>
        </div>
      ) : null}
      {!monitored ? (
        <Text as="p" color="color.text.subtle">{MSG.bylineNotMonitored}</Text>
      ) : claims.length === 0 ? (
        reading ? null : <Text as="p" color="color.text.subtle">{MSG.bylineEmpty}</Text>
      ) : (
        claims.map((c) => <Claim key={c.id} c={c} canEdit={canEdit} onDone={() => void refresh()} />)
      )}
    </main>
  );
}
