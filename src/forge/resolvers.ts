/**
 * Custom UI resolvers. Every handler takes the account id from the invocation context (never from
 * the payload) and the service checks that user's permissions before doing anything.
 */
import Resolver from '@forge/resolver';
import * as api from '../services/api';
import { Forbidden } from '../services/permissions';
import { callerFor, deps, ensureSchema } from './wiring';

type Payload = Record<string, unknown>;
type Ctx = { accountId?: string; extension?: Record<string, unknown> };

const resolver = new Resolver();

const s = (v: unknown): string => (typeof v === 'string' ? v : '');

/** Wrap a handler: schema, caller, and a stable error shape for the UI. */
function define(key: string, fn: (c: api.Caller, p: Payload, ctx: Ctx) => Promise<unknown>): void {
  resolver.define(key, async (req) => {
    try {
      await ensureSchema();
      const ctx = req.context as Ctx;
      return { ok: true, data: await fn(callerFor(ctx.accountId), (req.payload ?? {}) as Payload, ctx) };
    } catch (e) {
      if (e instanceof Forbidden) return { ok: false, error: 'forbidden', need: e.need };
      console.log(`resolver ${key} failed: ${e instanceof Error ? e.name : 'error'}`);
      return { ok: false, error: 'failed' };
    }
  });
}

define('overview', (c) => api.overview(deps, c));
define('retraction', (c, p) => api.retractionDetail(deps, c, s(p['id'])));
define('pageClaims', (c, p, ctx) => {
  // The byline is bound to the page in its extension context; the payload id is only a fallback.
  const content = (ctx.extension?.['content'] ?? {}) as { id?: unknown };
  return api.pageClaims(deps, c, s(content.id) || s(p['pageId']), p['polling'] === true);
});
define('classify', (c, p) => {
  const decision = p['decision'];
  if (decision !== 'correction' && decision !== 'change' && decision !== 'ignored') throw new Error('bad decision');
  const v = p['wrongSinceVersion'];
  return api.classify(deps, c, s(p['claimId']), decision, typeof v === 'number' ? v : undefined);
});
define('issueExposures', (c, _p, ctx) => {
  const issue = (ctx.extension?.['issue'] ?? {}) as { key?: unknown };
  return api.issueExposures(deps, c, s(issue.key));
});
define('approve', (c, p) => api.approve(deps, c, s(p['id']), typeof p['draft'] === 'string' ? p['draft'] : undefined));
define('dismiss', (c, p) => api.dismiss(deps, c, s(p['id']), s(p['reason'])));
define('editDraft', (c, p) => api.editDraftText(deps, c, s(p['id']), s(p['draft'])));
define('send', (c, p) => api.send(deps, c, Array.isArray(p['ids']) ? p['ids'].filter((x): x is string => typeof x === 'string') : []));
define('rescan', (c, p) => api.rescan(deps, c, s(p['id'])));
define('getSettings', (c) => api.getSettings(deps, c));
define('saveSettings', (c, p) => api.updateSettings(deps, c, p['settings']));
define('backfill', (c) => api.backfill(deps, c));
define('auditCsv', (c, p) => api.exportAudit(deps, c, typeof p['since'] === 'string' ? p['since'] : undefined));

export const handler = resolver.getDefinitions();
