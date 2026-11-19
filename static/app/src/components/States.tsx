import SectionMessage from '@atlaskit/section-message';
import Spinner from '@atlaskit/spinner';
import { Box } from '@atlaskit/primitives';
import { MSG } from '../copy';
import type { Result } from '../api';

export function Loading({ label }: { label: string }) {
  return (
    <Box padding="space.400">
      <Spinner size="medium" label={label} />
    </Box>
  );
}

export function Failure({ result }: { result: Extract<Result<unknown>, { ok: false }> }) {
  return (
    <Box padding="space.200">
      <SectionMessage appearance={result.error === 'forbidden' ? 'warning' : 'error'}>
        <p>{result.error === 'forbidden' ? MSG.forbidden(result.need) : MSG.failed}</p>
      </SectionMessage>
    </Box>
  );
}
