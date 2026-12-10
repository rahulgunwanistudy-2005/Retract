/** Confluence byline popup: the editor says whether each changed fact was wrong or the policy changed. */
import { useState } from 'react';
import Button from '@atlaskit/button/new';
import Lozenge from '@atlaskit/lozenge';
import { Inline, Stack, Text } from '@atlaskit/primitives';
import { call } from '../api';
import { MSG, dateLabel } from '../copy';
import { useResolver } from '../hooks';
import type { PageClaim, PageClaims } from '../types';
import { Failure, Loading } from '../components/States';
import { Notice, type NoticeState } from '../components/Notice';

type Decision = 'correction' | 'change' | 'ignored';
type ClassifyResult = { ok: true; status: Decision; retractionId: string | null } | { ok: false; reason: 'not_found' | 'already_classified' | 'bad_version' };

const DONE: Record<Exclude<PageClaim['status'], 'pending'>, string> = { correction: 'It was wrong', change: 'The policy changed', ignored: 'Not a fact' };
const RESULT: Record<Decision, string> = { correction: MSG.correctionStarted, change: MSG.policyChanged, ignored: MSG.ignored };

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

  const hint = c.suggestion === 'correction' ? 'Looks like a fix' : c.suggestion === 'change' ? 'Looks like a policy change' : null;
  return (
    <div className="rt-claim">
      <Stack space="space.100">
        <Text weight="semibold">{c.subject}</Text>
        <p className="rt-diff" style={{ margin: 0 }}>
          <del>{c.oldValue ?? c.oldSentence}</del> <ins>{c.newValue ?? c.newSentence ?? 'removed'}</ins>
        </p>
        <Text size="small" color="color.text.subtlest">
          Changed in version {c.toVersion}
          {c.wrongSince ? `. First published in version ${c.wrongSince.version} on ${dateLabel(c.wrongSince.at)}` : ''}
          {hint && c.suggestionReason ? `. ${hint}: ${c.suggestionReason}` : ''}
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
          <Inline space="space.100">
            <Lozenge appearance={c.status === 'correction' ? 'removed' : 'default'}>{DONE[c.status]}</Lozenge>
          </Inline>
        )}
        {notice ? <Notice {...notice} /> : null}
      </Stack>
    </div>
  );
}

export function Byline() {
  const { result, reload } = useResolver<PageClaims>('pageClaims');
  if (!result) return <Loading label="Loading fact changes" />;
  if (!result.ok) return <Failure result={result} />;
  const { monitored, canEdit, claims } = result.data;
  return (
    <main style={{ padding: 16, maxWidth: 520 }}>
      {!monitored ? (
        <Text as="p" color="color.text.subtle">{MSG.bylineNotMonitored}</Text>
      ) : claims.length === 0 ? (
        <Text as="p" color="color.text.subtle">{MSG.bylineEmpty}</Text>
      ) : (
        claims.map((c) => <Claim key={c.id} c={c} canEdit={canEdit} onDone={() => void reload()} />)
      )}
    </main>
  );
}
