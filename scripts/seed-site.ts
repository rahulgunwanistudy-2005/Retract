/**
 * Seed a real site with the demo scenario. Runs on your machine with your own credentials; the app
 * itself never needs write access to Confluence for this.
 *
 *   export ATLASSIAN_SITE=https://<your-site>.atlassian.net
 *   export ATLASSIAN_EMAIL=<you>            # an agent on the service desk
 *   export ATLASSIAN_API_TOKEN=<token>      # optional: without it the script asks, with hidden input
 *   npm run seed
 *
 * It creates a "Help Center" space, a "Customer Support" service project and ten demo customers at
 * example.com, then posts the scenario. To use an existing space or desk instead, also set:
 *
 *   export SEED_SPACE_KEY=KB
 *   export SEED_SERVICE_DESK_ID=1 SEED_REQUEST_TYPE_ID=10 SEED_PORTAL_ID=1
 *   export SEED_CUSTOMER_EMAIL='you+retract-{n}@example.com'   # {n} becomes 1 to 10
 *
 * If the keys HELPKB or HELP are taken, or you want a second copy, choose others:
 *
 *   export SEED_NEW_SPACE='CAREKB:Help Center 2' SEED_NEW_PROJECT='CARE:Customer Care'
 *   export SEED_CUSTOMER_EMAIL='care-{n}@example.com' SEED_STATE=.state-care.json
 *
 * Replies post back to back. To spread the ones sent while the article is wrong, so the timeline looks
 * like a real day, add seconds between them (about 45 replies): export SEED_PACE_SECONDS=45
 *
 * Progress is saved to seed/.state.json; run again to resume after an interruption.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import { Writable } from 'node:stream';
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
const email = need('ATLASSIAN_EMAIL');
const emailTemplate = process.env['SEED_CUSTOMER_EMAIL'] ?? 'retract-demo-{n}@example.com';
if (!emailTemplate.includes('{n}')) {
  console.error('SEED_CUSTOMER_EMAIL must contain {n}, for example you+retract-{n}@example.com');
  process.exit(1);
}

const basic = (token: string): string => 'Basic ' + Buffer.from(`${email}:${token}`).toString('base64');

function askHidden(question: string): Promise<string> {
  process.stdout.write(question);
  const silent = new Writable({ write: (_chunk, _enc, done) => done() });
  const rl = createInterface({ input: process.stdin, output: silent, terminal: true });
  return new Promise((resolve, reject) => {
    rl.on('SIGINT', () => {
      rl.close();
      reject(new Error('Cancelled'));
    });
    rl.question('', (answer) => {
      rl.close();
      process.stdout.write('\n');
      resolve(answer.trim());
    });
  });
}

/** Null when the token works on this site, otherwise what to do about it. */
async function tokenProblem(token: string): Promise<string | null> {
  if (!token) return 'Nothing was pasted.';
  const headers = { Authorization: basic(token), Accept: 'application/json' };
  if ((await fetch(`${site}/rest/api/3/myself`, { headers })).ok) return null;
  const { cloudId } = (await (await fetch(`${site}/_edge/tenant_info`)).json()) as { cloudId: string };
  const scoped = await fetch(`https://api.atlassian.com/ex/jira/${cloudId}/rest/api/3/myself`, { headers });
  if (scoped.ok || scoped.status === 403) return 'This is a token with scopes. Create one with the plain "Create API token" button instead.';
  return `The site did not accept this token for ${email}. Copy it again, or create a new one with "Create API token" (${token.length} characters were read).`;
}

/** Confluence answers 404, not 401, to a rejected login, so the token is checked before any work. */
async function readToken(): Promise<string> {
  const fromEnv = process.env['ATLASSIAN_API_TOKEN'];
  if (fromEnv) {
    const problem = await tokenProblem(fromEnv);
    if (!problem) return fromEnv;
    console.error(problem);
    process.exit(1);
  }
  for (;;) {
    const token = await askHidden('Paste the API token (input is hidden), then press Enter: ');
    const problem = await tokenProblem(token);
    if (!problem) return token;
    console.error(problem);
  }
}

const auth = basic(await readToken());
console.log('Token accepted.');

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

const optional = (field: string, env: string): Record<string, string> => (process.env[env] ? { [field]: process.env[env]! } : {});

/** "KEY:Name" */
const named = (field: string, env: string): Record<string, { key: string; name: string }> => {
  const v = process.env[env];
  if (!v) return {};
  const m = /^([A-Z][A-Z0-9]{1,9}):(.+)$/.exec(v);
  if (!m) {
    console.error(`${env} must look like KEY:Name`);
    process.exit(1);
  }
  return { [field]: { key: m[1]!, name: m[2]!.trim() } };
};

const file = new URL(`../seed/${process.env['SEED_STATE'] ?? '.state.json'}`, import.meta.url);
const state: SeedState = existsSync(file) ? (JSON.parse(readFileSync(file, 'utf8')) as SeedState) : emptyState();

const pace = Math.max(0, Number(process.env['SEED_PACE_SECONDS'] ?? 0) || 0);

const run = () =>
  seedSite(
    new Http(transport),
    {
      site,
      ...named('newSpace', 'SEED_NEW_SPACE'),
      ...named('newProject', 'SEED_NEW_PROJECT'),
      ...optional('spaceKey', 'SEED_SPACE_KEY'),
      ...optional('serviceDeskId', 'SEED_SERVICE_DESK_ID'),
      ...optional('requestTypeId', 'SEED_REQUEST_TYPE_ID'),
      ...optional('portalId', 'SEED_PORTAL_ID'),
      customerEmail: (n) => emailTemplate.replace('{n}', String(n)),
    },
    state,
    {
      save: (s) => writeFileSync(file, JSON.stringify(s, null, 2)),
      log: (line) => console.log(line),
      pause: () => new Promise((r) => setTimeout(r, 2000)),
      between: () => new Promise((r) => setTimeout(r, pace * 1000 * (0.4 + 1.2 * Math.random()))),
    },
  );

// fetch throws a TypeError when the connection drops. Progress is saved, so carry on where it stopped.
const MAX_DROPS = 10;
for (let drops = 0; ; ) {
  try {
    await run();
    break;
  } catch (err) {
    if (!(err instanceof TypeError) || ++drops > MAX_DROPS) throw err;
    console.error(`Connection dropped (${drops} of ${MAX_DROPS}). Continuing in 5 seconds.`);
    await new Promise((r) => setTimeout(r, 5000));
  }
}
console.log('Done. Next: edit the Refunds article and change "30 days" back to "14 days" (docs/JUDGE_GUIDE.md).');
