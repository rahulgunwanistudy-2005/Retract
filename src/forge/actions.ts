/**
 * Rovo actions (also exposed over rovo:mcp). Inputs are model-derived: they pick what to look at,
 * never who may look. The caller is the invoking user, checked by each service function.
 * Only stage-correction writes, and it only edits a draft; sending stays a human action in the UI.
 */
import * as api from '../services/api';
import { safeError } from '../services/deps';
import { Forbidden } from '../services/permissions';
import { accountIdOf, issueKeyOf, type FunctionContext } from '../util/invocation';
import { callerFor, deps, ensureSchema } from './wiring';

type Payload = Record<string, unknown>;

/** The invoking user comes from the platform's second argument, never from the payload. */
function action(key: string, fn: (c: api.Caller, p: Payload) => Promise<unknown>) {
  return async (payload: Payload, context: FunctionContext): Promise<unknown> => {
    try {
      await ensureSchema();
      return await fn(callerFor(accountIdOf(context)), payload ?? {});
    } catch (e) {
      if (e instanceof Forbidden) return { error: `You need to be a ${e.need} to use this.` };
      console.log(`action ${key} failed: ${safeError(e)}`);
      return { error: 'Retract could not complete this request.' };
    }
  };
}

export const checkClaim = action('check-claim', (c, p) => api.actionCheckClaim(deps, c, p['text']));
export const listRetractions = action('list-retractions', (c, p) => api.actionListRetractions(deps, c, { pageTitle: p['pageTitle'], state: p['state'] }));
export const getExposures = action('get-exposures', (c, p) => api.actionGetExposures(deps, c, issueKeyOf(p)));
export const explainRetraction = action('explain-retraction', (c, p) => api.actionExplainRetraction(deps, c, p['retractionId']));
export const stageCorrection = action('stage-correction', (c, p) => api.actionStageCorrection(deps, c, p['exposureId'], p['draft']));
