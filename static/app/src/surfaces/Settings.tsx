/** Jira admin page: what Retract watches, how it drafts, and how long it keeps evidence. */
import { useEffect, useState } from 'react';
import Button from '@atlaskit/button/new';
import Heading from '@atlaskit/heading';
import Select from '@atlaskit/select';
import TextField from '@atlaskit/textfield';
import Toggle from '@atlaskit/toggle';
import { Inline, Stack, Text } from '@atlaskit/primitives';
import { call } from '../api';
import { MSG, dateTimeLabel } from '../copy';
import { useResolver } from '../hooks';
import type { Overview, Settings as SettingsT, SettingsView } from '../types';
import { Failure, Loading } from '../components/States';
import { Notice, type NoticeState } from '../components/Notice';

type Opt<T extends string = string> = { label: string; value: T };
type SaveResult = { ok: true; settings: SettingsT } | { ok: false; errors: string[] };

const TONES: Opt<SettingsT['tone']>[] = [
  { label: 'Neutral', value: 'neutral' },
  { label: 'Warm', value: 'warm' },
  { label: 'Brief', value: 'brief' },
];
const VISIBILITY: Opt<SettingsT['replyVisibility']>[] = [
  { label: 'Reply to the customer', value: 'public' },
  { label: 'Internal note for the agent', value: 'internal' },
];
const DATE_ORDER: Opt<SettingsT['dateOrder']>[] = [
  { label: 'Month first (12/1/2026)', value: 'MDY' },
  { label: 'Day first (1/12/2026)', value: 'DMY' },
];

function Field({ id, label, help, children }: { id: string; label: string; help?: string; children: React.ReactNode }) {
  return (
    <Stack space="space.075">
      <label htmlFor={id}>
        <Text weight="semibold">{label}</Text>
      </label>
      {children}
      {help ? <Text size="small" color="color.text.subtlest">{help}</Text> : null}
    </Stack>
  );
}

export function Settings() {
  const { result } = useResolver<SettingsView>('getSettings');
  const overview = useResolver<Overview>('overview', {}, 10_000);
  const [draft, setDraft] = useState<SettingsT | null>(null);
  const [saving, setSaving] = useState(false);
  const [notice, setNotice] = useState<NoticeState | null>(null);
  const [jobNotice, setJobNotice] = useState<NoticeState | null>(null);

  useEffect(() => {
    if (result?.ok) setDraft(result.data.settings);
  }, [result]);

  if (!result || (result.ok && !draft)) return <Loading label="Loading settings" />;
  if (!result.ok) return <Failure result={result} />;
  const s = draft!;
  const { options } = result.data;
  const spaceOpts: Opt[] = options.spaces.map((x) => ({ label: `${x.name} (${x.key})`, value: x.id }));
  const projectOpts: Opt[] = options.projects.map((x) => ({ label: `${x.name} (${x.key})`, value: x.key }));
  const set = <K extends keyof SettingsT>(k: K, v: SettingsT[K]) => setDraft({ ...s, [k]: v });
  const backfill = overview.result?.ok ? overview.result.data.backfill : null;

  async function save() {
    setSaving(true);
    const r = await call<SaveResult>('saveSettings', { settings: s });
    setSaving(false);
    if (!r.ok) setNotice({ kind: 'error', text: r.error === 'forbidden' ? MSG.forbidden(r.need) : MSG.failed });
    else if (!r.data.ok) setNotice({ kind: 'error', text: `Not saved. ${r.data.errors.join('; ')}` });
    else {
      setDraft(r.data.settings);
      setNotice({ kind: 'success', text: MSG.settingsSaved });
    }
  }

  async function startBackfill() {
    const r = await call<{ jobId: string | null }>('backfill');
    if (!r.ok) setJobNotice({ kind: 'error', text: r.error === 'forbidden' ? MSG.forbidden(r.need) : MSG.failed });
    else setJobNotice(r.data.jobId ? { kind: 'success', text: MSG.backfillStarted } : { kind: 'error', text: 'Choose at least one service project and save first.' });
    void overview.reload();
  }

  async function downloadAudit() {
    const r = await call<string>('auditCsv');
    if (!r.ok) return setJobNotice({ kind: 'error', text: r.error === 'forbidden' ? MSG.forbidden(r.need) : MSG.failed });
    const url = URL.createObjectURL(new Blob([r.data], { type: 'text/csv' }));
    const a = document.createElement('a');
    a.href = url;
    a.download = `retract-audit-${new Date().toISOString().slice(0, 10)}.csv`;
    a.click();
    URL.revokeObjectURL(url);
  }

  return (
    <main className="rt-main">
      {/* Jira already shows the page title above the frame. */}
      <h1 className="rt-sr">Retract settings</h1>
      <Stack space="space.400">
        <Stack space="space.200">
          <Heading size="small" as="h2">
            What to watch
          </Heading>
          <Field id="spaces" label="Knowledge base spaces" help="Retract reads page history in these spaces when an article changes.">
            <Select<Opt, true> inputId="spaces" isMulti options={spaceOpts} value={spaceOpts.filter((o) => s.spaceIds.includes(o.value))} onChange={(v) => set('spaceIds', v.map((o) => o.value))} placeholder="Choose spaces" />
          </Field>
          <Field id="projects" label="Service projects" help="Agent replies in these projects are indexed and checked against corrections.">
            <Select<Opt, true> inputId="projects" isMulti options={projectOpts} value={projectOpts.filter((o) => s.projectKeys.includes(o.value))} onChange={(v) => set('projectKeys', v.map((o) => o.value))} placeholder="Choose projects" />
          </Field>
        </Stack>

        <Stack space="space.200">
          <Heading size="small" as="h2">
            Corrections
          </Heading>
          <Field id="visibility" label="Send corrections as">
            <Select<Opt<SettingsT['replyVisibility']>> inputId="visibility" options={VISIBILITY} value={VISIBILITY.find((o) => o.value === s.replyVisibility) ?? null} onChange={(v) => v && set('replyVisibility', v.value)} />
          </Field>
          <Field id="tone" label="Tone of drafts">
            <Select<Opt<SettingsT['tone']>> inputId="tone" options={TONES} value={TONES.find((o) => o.value === s.tone) ?? null} onChange={(v) => v && set('tone', v.value)} />
          </Field>
          <Inline space="space.100" alignBlock="center">
            <Toggle id="llm" isChecked={s.llmEnabled} onChange={() => set('llmEnabled', !s.llmEnabled)} />
            <label htmlFor="llm">
              <Text>Use Atlassian AI to find reworded facts and draft replies</Text>
            </label>
          </Inline>
          <Text size="small" color="color.text.subtlest">
            Off, Retract uses its rule engine only. Drafts are always checked against the article before anyone can approve them.
          </Text>
        </Stack>

        <Stack space="space.200">
          <Heading size="small" as="h2">
            Reading values
          </Heading>
          <Field id="dateOrder" label="Dates written like 1/12 mean">
            <Select<Opt<SettingsT['dateOrder']>> inputId="dateOrder" options={DATE_ORDER} value={DATE_ORDER.find((o) => o.value === s.dateOrder) ?? null} onChange={(v) => v && set('dateOrder', v.value)} />
          </Field>
          <Field id="currency" label="Currency for a plain $ sign" help="Three-letter code, for example USD or AUD.">
            <TextField id="currency" value={s.dollarCurrency} maxLength={3} onChange={(e) => set('dollarCurrency', e.currentTarget.value.toUpperCase())} />
          </Field>
        </Stack>

        <Stack space="space.200">
          <Heading size="small" as="h2">
            Privacy
          </Heading>
          <Field id="retention" label="Keep evidence for (days)" help="Snippets of agent replies are deleted after this many days. Between 30 and 1095.">
            <TextField id="retention" type="number" min={30} max={1095} value={String(s.retentionDays)} onChange={(e) => set('retentionDays', Number(e.currentTarget.value))} />
          </Field>
        </Stack>

        <Inline space="space.100" alignBlock="center">
          <Button appearance="primary" isLoading={saving} onClick={() => void save()}>
            Save settings
          </Button>
          {notice ? <Notice {...notice} /> : null}
        </Inline>

        <Stack space="space.200">
          <Heading size="small" as="h2">
            Index and audit
          </Heading>
          <Text as="p">
            Index earlier replies in the chosen projects, as far back as evidence is kept, so past mistakes can be found. New replies are indexed as they are posted.
          </Text>
          {backfill ? (
            <Text size="small" color="color.text.subtle">
              Last backfill: {backfill.state}, {backfill.done} requests, updated {dateTimeLabel(backfill.updatedAt)}
              {backfill.error ? `. ${backfill.error}` : ''}
            </Text>
          ) : null}
          <Inline space="space.100">
            <Button onClick={() => void startBackfill()}>Index past replies</Button>
            <Button appearance="subtle" onClick={() => void downloadAudit()}>
              Download audit log
            </Button>
          </Inline>
          {jobNotice ? <Notice {...jobNotice} /> : null}
        </Stack>
      </Stack>
    </main>
  );
}
