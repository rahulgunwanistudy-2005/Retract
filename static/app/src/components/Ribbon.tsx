/**
 * The Wrong Window ribbon: article versions on a time axis, the span when the fact was wrong as a
 * hatched band, and one tick per affected request at the moment the customer was told.
 * The sentence underneath carries the same information in words.
 */
import { token } from '@atlaskit/tokens';
import { Box, Stack, Text } from '@atlaskit/primitives';
import { TIER, dateLabel, dateTimeLabel, duration, plural } from '../copy';
import type { ExposureView, Tier, VersionMark } from '../types';

const TICK_HEIGHT: Record<Tier, number> = { exact: 40, probable: 28, possible: 16 };
const TICK_COLOR: Record<Tier, string> = {
  exact: token('color.icon.danger', '#c9372c'),
  probable: token('color.icon.warning', '#e56910'),
  possible: token('color.icon.discovery', '#8270db'),
};

export interface RibbonProps {
  wrongSinceAt: string;
  wrongSinceVersion: number;
  correctedAt: string;
  versions: VersionMark[];
  exposures: ExposureView[];
  selectedId: string | null;
  onSelect: (id: string) => void;
}

export function Ribbon({ wrongSinceAt, wrongSinceVersion, correctedAt, versions, exposures, selectedId, onSelect }: RibbonProps) {
  const from = Date.parse(wrongSinceAt);
  const to = Date.parse(correctedAt);
  const span = Math.max(to - from, 3_600_000);
  const before = versions.filter((v) => v.number < wrongSinceVersion).sort((a, b) => b.number - a.number)[0];
  // Give the wrong window most of the width; an earlier version further back sits at the left edge.
  const start = from - Math.min(before ? from - Date.parse(before.createdAt) : span * 0.15, span * 0.35) - span * 0.04;
  const end = to + span * 0.1;
  const pos = (t: number) => `${Math.min(100, Math.max(0, ((t - start) / (end - start)) * 100)).toFixed(2)}%`;
  const shown = versions.filter((v) => v === before || (Date.parse(v.createdAt) >= start && Date.parse(v.createdAt) <= end));
  const live = exposures.filter((e) => e.state !== 'dismissed');
  // Within two days the dates alone do not tell the ends apart, so show the times.
  const at = to - from < 2 * 86_400_000 ? dateTimeLabel : dateLabel;
  const n = (t: Tier) => live.filter((e) => e.tier === t).length;
  const correctionVersion = shown.find((v) => Math.abs(Date.parse(v.createdAt) - to) < 60_000)?.number;

  return (
    <Stack space="space.100">
      <div style={{ position: 'relative', height: 112 }} role="group" aria-label="Wrong window">
        <div className="rt-band" style={{ left: pos(from), width: `calc(${pos(to)} - ${pos(from)})` }} aria-hidden="true" />
        <div aria-hidden="true" style={{ position: 'absolute', left: 0, right: 0, top: '50%', height: 2, background: token('color.border.bold', '#758195') }} />
        {shown.map((v) => {
          const key = v.number === wrongSinceVersion || v.number === correctionVersion;
          return (
            <div key={v.number} aria-hidden="true" style={{ position: 'absolute', left: `max(12px, ${pos(Date.parse(v.createdAt))})`, top: '50%', transform: 'translateX(-50%)', textAlign: 'center' }}>
              <div style={{ width: 2, height: key ? 14 : 8, margin: '0 auto', background: key ? token('color.border.bold', '#758195') : token('color.border', '#091e4224') }} />
              <span style={{ font: token('font.body.small', '400 12px/16px ui-sans-serif, system-ui, sans-serif'), padding: '0 2px', background: token('elevation.surface', '#fff'), color: key ? token('color.text', '#172b4d') : token('color.text.subtlest', '#626f86') }}>{key ? <strong>v{v.number}</strong> : `v${v.number}`}</span>
            </div>
          );
        })}
        {live.map((e) => (
          <button
            key={e.id}
            type="button"
            className="rt-tick"
            aria-pressed={selectedId === e.id}
            aria-label={`${e.issueKey}, ${TIER[e.tier]}, told ${dateTimeLabel(e.toldAt)}`}
            title={`${e.issueKey}: ${TIER[e.tier]}, ${dateTimeLabel(e.toldAt)}`}
            onClick={() => onSelect(e.id)}
            style={{ left: pos(Date.parse(e.toldAt)), height: TICK_HEIGHT[e.tier], background: e.state === 'sent' ? token('color.icon.success', '#6a9a23') : TICK_COLOR[e.tier] }}
          />
        ))}
      </div>
      <Box>
        <Text as="p">
          The article was wrong from {at(wrongSinceAt)} (version {wrongSinceVersion}) to {at(correctedAt)}, {duration(to - from)}. In that window agents told{' '}
          {plural(n('exact') + n('probable'), 'customer', 'customers')} the old value ({n('exact')} exact, {n('probable')} likely), and {plural(n('possible'), 'more request needs', 'more requests need')} a decision.
        </Text>
      </Box>
    </Stack>
  );
}
