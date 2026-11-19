import { publishGlobal } from '@forge/realtime';
import type { Publisher } from './realtime';

/** Publishing is best effort: a failure must never fail the job that reports progress. */
export const forgePublisher: Publisher = async (channel, event) => {
  try {
    await publishGlobal(channel, event);
  } catch {
    // The UI polls as well; dropping one progress event is harmless.
  }
};
