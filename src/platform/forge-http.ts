/** Forge transport: requestJira / requestConfluence as the user or as the app. */
import api, { assumeTrustedRoute } from '@forge/api';
import type { HttpResponse, Transport } from './http';

export const forgeTransport: Transport = async (product, as, p, req) => {
  const client = as === 'user' ? api.asUser() : api.asApp();
  // Every path is built with `path`/`query` in http.ts, which percent-encode all values.
  const route = assumeTrustedRoute(p);
  const init = {
    method: req.method ?? 'GET',
    headers: { Accept: 'application/json', ...(req.body !== undefined ? { 'Content-Type': 'application/json' } : {}) },
    ...(req.body !== undefined ? { body: JSON.stringify(req.body) } : {}),
  };
  const res = product === 'jira' ? await client.requestJira(route, init) : await client.requestConfluence(route, init);
  const out: HttpResponse = {
    status: res.status,
    header: (name) => res.headers.get(name),
    text: () => res.text(),
  };
  return out;
};
