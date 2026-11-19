/**
 * Rovo actions (also exposed over rovo:mcp). Inputs are model-derived: they pick what to look at,
 * never who may look. The caller is the invoking user, checked by each service function.
 * Only stage-correction writes, and it only edits a draft; sending stays a human action in the UI.
 */
import * as api from '../services/api';
import { Forbidden } from '../services/permissions';
import { callerFor, deps, ensureSchema } from './wiring';

type Payload = Record<string, unknown>;
type Context = { accountId?: string; principal?: { accountId?: string } };

function action(fn: (c: api.Caller, p: Payload) => Promise<unknown>) {
  return async (payload: Payload, context: Context): Promise<unknown> => {
    try {
      await ensureSchema();
      const accountId = context?.accountId ?? context?.principal?.accountId ?? (payload['context'] as Context | undefined)?.accountId;
      return await fn(callerFor(accountId), payload ?? {});
    } catch (e) {
      if (e instanceof Forbidden) return { error: `You need to be a ${e.need} to use this.` };
      return { error: 'Retract could not complete this request.' };
    }
  };
}

export const checkClaim = action((c, p) => api.actionCheckClaim(deps, c, p['text']));
export const listRetractions = action((c, p) => api.actionListRetractions(deps, c, { pageTitle: p['pageTitle'], state: p['state'] }));
export const getExposures = action((c, p) => api.actionGetExposures(deps, c, p['issueKey']));
export const explainRetraction = action((c, p) => api.actionExplainRetraction(deps, c, p['retractionId']));
export const stageCorrection = action((c, p) => api.actionStageCorrection(deps, c, p['exposureId'], p['draft']));
