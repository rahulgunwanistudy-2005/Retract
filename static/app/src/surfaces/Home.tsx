/** Jira global page: corrections on the left, the selected one on the right. */
import { useEffect, useMemo, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Lozenge from '@atlaskit/lozenge';
import SectionMessage from '@atlaskit/section-message';
import { Inline, Stack, Text } from '@atlaskit/primitives';
import { router } from '@forge/bridge';
import { call } from '../api';
import { MSG, SEND_RESULT, TIER, dateLabel, plural } from '../copy';
import { settingsPath } from '../links';
import { useProgress, useResolver } from '../hooks';
import type { DecisionOutcome, ExposureView, Overview, RetractionDetail, RetractionSummary, SendOutcome, Tier } from '../types';
import { ExposureCard } from '../components/ExposureCard';
import { Fact } from '../components/Fact';
import { Ribbon } from '../components/Ribbon';
import { Failure, Loading } from '../components/States';
import { Notice, type NoticeState } from '../components/Notice';

const TIERS: Tier[] = ['exact', 'probable', 'possible'];
const SEND_BATCH = 10;
const APPROVE_BATCH = 5;

async function openSettings(): Promise<void> {
  const to = await settingsPath();
  if (to) await router.navigate(to);
}

const capital = (s: string): string => s.charAt(0).toUpperCase() + s.slice(1);

function ListItem({ r, current, onPick }: { r: RetractionSummary; current: boolean; onPick: () => void }) {
  const open = r.counts.exact + r.counts.probable - r.counts.sent;
  return (
    <button type="button" className="rt-list-item" aria-current={current ? 'true' : undefined} onClick={onPick}>
      <Stack space="space.050">
        <Text weight="semibold">{r.page.title}</Text>
        <Text size="small">
          {capital(r.subject)}: <span className="rt-struck">{r.oldValue}</span> {r.newValue}
        </Text>
        <Inline space="space.100" alignBlock="center">
          {r.state === 'scanning' ? <Lozenge appearance="inprogress">Finding requests</Lozenge> : open > 0 ? <Lozenge appearance="removed">{plural(open, 'to correct', 'to correct')}</Lozenge> : <Lozenge appearance="success">Done</Lozenge>}
          <Text size="small" color="color.text.subtlest">
            Corrected {dateLabel(r.correctedAt)}
          </Text>
        </Inline>
      </Stack>
    </button>
  );
}

function Detail({ id }: { id: string }) {
  const { result, reload } = useResolver<RetractionDetail | null>('retraction', { id });
  const [selected, setSelected] = useState<string | null>(null);
  const [sending, setSending] = useState(false);
  const [approving, setApproving] = useState<Tier | null>(null);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const scanning = result?.ok && result.data?.retraction.state === 'scanning';
  useProgress(() => void reload());
  useEffect(() => {
    if (!scanning) return;
    const t = setInterval(() => void reload(), 4000);
    return () => clearInterval(t);
  }, [scanning, reload]);
  useEffect(() => {
    setSelected(null);
    setNotice(null);
  }, [id]);

  if (!result) return <Loading label="Loading correction" />;
  if (!result.ok) return <Failure result={result} />;
  const d = result.data;
  if (!d) return <SectionMessage appearance="warning"><p>This correction no longer exists.</p></SectionMessage>;
  const r = d.retraction;
  const approved = d.exposures.filter((e) => e.state === 'approved');
  const byTier = (t: Tier) => d.exposures.filter((e) => e.tier === t);
  const drafted = (t: Tier) => byTier(t).filter((e) => e.state === 'drafted').length;

  /** Approve every drafted correction in one tier. Possible matches have no draft, so they stay single decisions. */
  async function approveTier(t: Tier) {
    setApproving(t);
    setNotice(null);
    const ids = byTier(t).filter((e) => e.state === 'drafted').map((e) => e.id);
    let done = 0;
    let problem: string | null = null;
    for (let i = 0; i < ids.length && !problem; i += APPROVE_BATCH) {
      const results = await Promise.all(ids.slice(i, i + APPROVE_BATCH).map((id) => call<DecisionOutcome>('approve', { id })));
      for (const res of results) {
        if (!res.ok) problem = res.error === 'forbidden' ? MSG.forbidden(res.need) : MSG.failed;
        else if (res.data.ok) done++;
        else problem = MSG.invalidState;
      }
    }
    setApproving(null);
    setNotice(problem ? { kind: 'error', text: `${plural(done, 'draft', 'drafts')} approved. ${problem}` } : { kind: 'success', text: `${plural(done, 'draft', 'drafts')} approved. Nothing is sent until you select Send approved.` });
    void reload();
  }

  async function sendApproved() {
    setSending(true);
    const outcomes: SendOutcome[] = [];
    for (let i = 0; i < approved.length; i += SEND_BATCH) {
      const res = await call<Array<{ outcome: SendOutcome }>>('send', { ids: approved.slice(i, i + SEND_BATCH).map((e) => e.id) });
      if (!res.ok) {
        setNotice({ kind: 'error', text: res.error === 'forbidden' ? MSG.forbidden(res.need) : MSG.failed });
        break;
      }
      outcomes.push(...res.data.map((x) => x.outcome));
    }
    setSending(false);
    const sent = outcomes.filter((o) => o === 'sent' || o === 'already_sent').length;
    const other = outcomes.find((o) => o !== 'sent' && o !== 'already_sent');
    if (outcomes.length) setNotice(other ? { kind: 'error', text: `${plural(sent, 'correction', 'corrections')} sent. ${SEND_RESULT[other]}` } : { kind: 'success', text: `${plural(sent, 'correction', 'corrections')} sent.` });
    void reload();
  }

  function select(exposureId: string) {
    setSelected(exposureId);
    document.getElementById(`exposure-${exposureId}`)?.scrollIntoView({ behavior: 'smooth', block: 'center' });
  }

  return (
    <Stack space="space.300">
      <Stack space="space.100">
        <Inline space="space.100" alignBlock="center" shouldWrap>
          <Heading size="small" as="h2">
            {capital(r.subject)}
          </Heading>
          <Text color="color.text.subtle">in</Text>
          {r.page.url && d.pageVisible ? (
            <button type="button" className="rt-link" onClick={() => void router.open(r.page.url!)}>
              {r.page.title}
            </button>
          ) : (
            <Text color="color.text.subtle">{r.page.title}</Text>
          )}
        </Inline>
        <Fact oldValue={r.oldValue} newValue={r.newValue} />
        {d.claim ? (
          <Text as="p" color="color.text.subtle">
            Version {d.claim.fromVersion} said: {d.claim.oldSentence}
          </Text>
        ) : !d.pageVisible ? (
          <Text as="p" color="color.text.subtle">{MSG.restricted}</Text>
        ) : null}
      </Stack>
      <Ribbon wrongSinceAt={r.wrongSinceAt} wrongSinceVersion={r.wrongSinceVersion} correctedAt={r.correctedAt} versions={d.versions} exposures={d.exposures} selectedId={selected} onSelect={select} />
      {scanning ? <Text color="color.text.subtle">Finding requests that repeated the old value. This page updates as they are found.</Text> : null}
      <Inline space="space.100" alignBlock="center" shouldWrap>
        <Button appearance="primary" isDisabled={approved.length === 0} isLoading={sending} onClick={() => void sendApproved()}>
          {`Send approved (${approved.length})`}
        </Button>
        <Button appearance="subtle" onClick={() => void call('rescan', { id: r.id }).then(() => reload())}>
          Search again
        </Button>
      </Inline>
      {notice ? <Notice {...notice} /> : null}
      {d.exposures.length === 0 && !scanning ? <Text color="color.text.subtle">No requests repeated the old value while it was published.</Text> : null}
      {TIERS.map((t) =>
        byTier(t).length ? (
          <Stack key={t} space="space.150">
            <Inline spread="space-between" alignBlock="center" space="space.100" shouldWrap>
              <Heading size="small" as="h3">
                {`${TIER[t]} (${byTier(t).length})`}
              </Heading>
              {drafted(t) > 1 ? (
                <Button isLoading={approving === t} isDisabled={approving !== null && approving !== t} onClick={() => void approveTier(t)}>
                  {`Approve all ${drafted(t)}`}
                </Button>
              ) : null}
            </Inline>
            {byTier(t).map((e: ExposureView) => (
              <ExposureCard key={e.id} exposure={e} oldValue={r.oldValue} selected={selected === e.id} onChanged={() => void reload()} />
            ))}
          </Stack>
        ) : null,
      )}
    </Stack>
  );
}

export function Home() {
  const { result, reload } = useResolver<Overview>('overview', {}, 30_000);
  const [picked, setPicked] = useState<string | null>(null);
  useProgress(() => void reload());
  const list = useMemo(() => (result?.ok ? result.data.retractions : []), [result]);
  const current = picked ?? list[0]?.id ?? null;

  if (!result) return <Loading label="Loading corrections" />;
  if (!result.ok) return <Failure result={result} />;
  const o = result.data;

  return (
    <div className="rt-split">
      <nav aria-label="Corrections">
        <div style={{ padding: '24px 16px 12px' }}>
          <Stack space="space.050">
            <Heading size="medium" as="h1">
              Corrections
            </Heading>
            <Text size="small" color="color.text.subtlest">
              {plural(o.index.comments, 'agent reply', 'agent replies')} indexed
              {o.index.lastIndexedAt ? `, last on ${dateLabel(o.index.lastIndexedAt)}` : ''}
            </Text>
          </Stack>
        </div>
        {list.map((r) => (
          <ListItem key={r.id} r={r} current={r.id === current} onPick={() => setPicked(r.id)} />
        ))}
      </nav>
      <main className="rt-main">
        {!o.configured ? (
          <SectionMessage appearance="information">
            <Stack space="space.150" alignInline="start">
              <p>{o.isAdmin ? MSG.notConfigured : MSG.notConfiguredAgent}</p>
              {o.isAdmin ? <Button onClick={() => void openSettings()}>Open settings</Button> : null}
            </Stack>
          </SectionMessage>
        ) : null}
        {current ? <Detail id={current} /> : o.configured ? <Text as="p" color="color.text.subtle">{MSG.noCorrections}</Text> : null}
      </main>
    </div>
  );
}
