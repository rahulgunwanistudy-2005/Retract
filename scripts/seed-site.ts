/**
 * Seed a real site with the demo scenario. Runs on your machine with your own credentials; the app
 * itself never needs write access to Confluence for this.
 *
 *   export ATLASSIAN_SITE=https://<your-site>.atlassian.net
 *   export ATLASSIAN_EMAIL=<you>            # an agent on the service desk
 *   export ATLASSIAN_API_TOKEN=<token>      # id.atlassian.com > Security > API tokens
 *   export SEED_SPACE_KEY=KB                # an existing Confluence space Retract will watch
 *   export SEED_SERVICE_DESK_ID=1           # from the service project's portal settings
 *   export SEED_REQUEST_TYPE_ID=10          # a request type with Summary and Description
 *   export SEED_CUSTOMER_EMAIL='you+retract-{n}@example.com'   # {n} becomes 1, 2, 3...
 *   export SEED_PORTAL_ID=1                 # optional, for help-center article links
 *   npm run seed
 *
 * Progress is saved to seed/.state.json; run again to resume after an interruption. Delete the
 * file to seed a fresh copy (rename or remove the old pages first, titles must be unique).
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { Http, type HttpResponse, type Transport } from '../src/platform/http';
import { emptyState, seedSite, type SeedState } from '../seed/live';

const need = (k: string): string => {
  const v = process.env[k];
  if (!v) {
    console.error(`Set ${k} (see the comment at the top of scripts/seed-site.ts).`);
    process.exit(1);
  }
  return v;
};

const site = need('ATLASSIAN_SITE').replace(/\/+$/, '');
const auth = 'Basic ' + Buffer.from(`${need('ATLASSIAN_EMAIL')}:${need('ATLASSIAN_API_TOKEN')}`).toString('base64');
const emailTemplate = need('SEED_CUSTOMER_EMAIL');
if (!emailTemplate.includes('{n}')) {
  console.error('SEED_CUSTOMER_EMAIL must contain {n}, for example you+retract-{n}@example.com');
  process.exit(1);
}

const transport: Transport = async (_product, _as, p, req): Promise<HttpResponse> => {
  const res = await fetch(site + p, {
    method: req.method ?? 'GET',
    headers: { Authorization: auth, Accept: 'application/json', ...(req.body === undefined ? {} : { 'Content-Type': 'application/json' }) },
    ...(req.body === undefined ? {} : { body: JSON.stringify(req.body) }),
  });
  const text = await res.text();
  if (res.status >= 400) console.error(`${req.method ?? 'GET'} ${p.split('?')[0]} -> ${res.status} ${text.slice(0, 300)}`);
  return { status: res.status, header: (n) => res.headers.get(n), text: async () => text };
};

const file = new URL('../seed/.state.json', import.meta.url);
const state: SeedState = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as SeedState) : emptyState();

await seedSite(
  new Http(transport),
  {
    site,
    spaceKey: need('SEED_SPACE_KEY'),
    serviceDeskId: need('SEED_SERVICE_DESK_ID'),
    requestTypeId: need('SEED_REQUEST_TYPE_ID'),
    customerEmail: (n) => emailTemplate.replace('{n}', String(n)),
    ...(process.env['SEED_PORTAL_ID'] ? { portalId: process.env['SEED_PORTAL_ID'] } : {}),
  },
  state,
  {
    save: (s) => writeFileSync(file, JSON.stringify(s, null, 2)),
    log: (line) => console.log(line),
    pause: () => new Promise((r) => setTimeout(r, 2000)),
  },
);
console.log('Done. Next: edit the Refunds article and change "30 days" back to "14 days" (docs/JUDGE_GUIDE.md).');
