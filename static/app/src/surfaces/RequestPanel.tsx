/** JSM request panel: outdated facts this request was told, with the correction to send. */
import { Stack, Text } from '@atlaskit/primitives';
import { MSG, dateLabel } from '../copy';
import { useResolver } from '../hooks';
import type { ExposureView, RetractionSummary } from '../types';
import { ExposureCard } from '../components/ExposureCard';
import { Fact } from '../components/Fact';
import { Failure, Loading } from '../components/States';

type PanelItem = ExposureView & { retraction: RetractionSummary | null };

export function RequestPanel() {
  const { result, reload } = useResolver<PanelItem[]>('issueExposures');
  if (!result) return <Loading label="Checking this request" />;
  if (!result.ok) return <Failure result={result} />;
  const items = result.data.filter((e) => e.state !== 'dismissed');
  if (items.length === 0) return <main style={{ padding: 8 }}><Text as="p" color="color.text.subtle">{MSG.panelEmpty}</Text></main>;
  return (
    <main style={{ padding: 8 }}>
    <Stack space="space.300">
      {items.map((e) => (
        <Stack key={e.id} space="space.100">
          {e.retraction ? (
            <>
              <Text size="small" color="color.text.subtle">
                {e.retraction.subject} in {e.retraction.page.title}, corrected {dateLabel(e.retraction.correctedAt)}
              </Text>
              <Fact oldValue={e.retraction.oldValue} newValue={e.retraction.newValue} />
            </>
          ) : null}
          <ExposureCard exposure={e} oldValue={e.retraction?.oldValue ?? null} showIssueLink={false} onChanged={() => void reload()} />
        </Stack>
      ))}
    </Stack>
    </main>
  );
}
