# Platform facts

Every fact here has a source. **V** = confirmed in current docs (date read). **P** = proven by a probe
on the dev site. **VERIFY** = still open; the probe that settles it is named.

## Toolchain

| Fact | Status | Source |
|---|---|---|
| `@forge/cli` 15.1.0 requires Node `^22.23.4 \|\| ^24.22.1 \|\| >=26.12.1`; Node 24.19 is refused. Repo pins 24.22.3 in `.nvmrc`. | P (19 Nov) | CLI error output |
| `forge lint` needs an authenticated CLI (`forge login` or `FORGE_EMAIL`/`FORGE_API_TOKEN`). | P (19 Nov) | CLI error output |
| CLI usage analytics turned off on this machine (`forge settings set usage-analytics false`). | P (19 Nov) | |
| SDK versions in use: `@forge/api` 8.5.0, `@forge/sql` 4.0.10, `@forge/llm` 1.0.10, `@forge/kvs` 2.1.2, `@forge/events` 3.0.10, `@forge/realtime` 1.0.3, `@forge/resolver` 2.0.2, `@forge/bridge` 7.3.0. | V (npm, 19 Nov) | npm registry |

## Modules (read 19 Nov 2026)

| Module | Fact | Status | Source |
|---|---|---|---|
| `rovo:mcp` | Properties `key` (`^[a-zA-Z0-9_-]+$`), `name` (max 30), `tools` (action keys, max 50, each < 64 chars). One per app. Preview. External exposure off by default; enabled per installation under Atlassian Administration > Apps > Sites > *site* > Connected apps. Endpoint `https://mcp.atlassian.com/forge/<appId UUID>`. OAuth 2.1; tools run with the invoking user's permissions. | V | developer.atlassian.com/platform/forge/manifest-reference/modules/rovo-mcp/ |
| `rovo:skill` | `key`, `source.dir` (must contain `SKILL.md`), optional `dependencies.tools` (action keys). Frontmatter `name` 1-64 chars lowercase/hyphen and equal to dir name; `description` 1-1,024 (use 50+); optional `allowed-tools` (space-separated, must include every dependency). Body <= 500 lines. No executable scripts; no skill-to-skill deps in Preview. | V | .../modules/rovo-skill/ |
| `rovo:agent` | `key`, `name` (max 30), `prompt` (inline or `resource:` path), optional `description`, `icon`, `conversationStarters`, `actions`, `skills` (Preview), `followUpPrompt`. Status label not shown on the page. | V | .../modules/rovo-agent/ |
| `action` | `key`, `name`, `function`, `actionVerb` (GET, CREATE, UPDATE, DELETE, TRIGGER), `description`, `inputs.<name>.{title,type,required,description}`. Handler gets `(payload, context)`; inputs are top-level payload keys, plus `payload.context.jira.issueKey` when a request is open; the caller is `context.principal.accountId` (resolvers differ: top-level `accountId`). Inputs are LLM-derived: never use them for authorisation. Agents run from automation rules will not invoke non-GET actions. Return value: any string or JSON, 1 MB max. | V (live, 22 Dec) | .../modules/rovo-action/ |
| `llm` | `modules.llm: [{ key, model: [claude] }]`. `chat({ model, messages, max_completion_tokens?, temperature?, top_p?, tools? })`; `list()` returns `{ models: [{ model, status: active\|deprecated }] }`. Some models reject `temperature`/`top_p`; never send both. Adding the module is a major version. Keeps Runs on Atlassian eligibility. | V | .../runtime-reference/forge-llms-api-reference/ |
| `app.compatibility` | One required product, one optional; required product governs install, storage and residency. **Multi-app apps with a required product can only be listed on Marketplace as paid apps.** Cannot remove `compatibility` once deployed. | V | .../platform/forge/app-compatibility/ |

| `jira:globalPage` | One per app; `layout: blank` gives the full page to the app; `pages`/`sections` for sub-navigation. | V | .../manifest-reference/modules/jira-global-page/ |
| `jira:issuePanel` | Renders on the issue view, including the JSM agent view of a request; `icon` required. Extension context carries `issue.key`. | V | .../manifest-reference/modules/jira-issue-panel/ |
| `confluence:contentBylineItem` | `title`, `tooltip`, `icon`, `viewportSize`; extension context carries `content.id` and `space.key`. | V | .../manifest-reference/modules/confluence-content-byline-item/ |
| `scheduledTrigger` | `interval`: `fiveMinute`, `hour`, `day` or `week`; handler receives `{ context }`. | V | .../manifest-reference/modules/scheduled-trigger/ |
| `consumer` + async events | `{ key, queue, function }`; handler `(event, context)` reads `event.body`. `Queue.push` takes at most 50 events and 200 KB per call. Consumer timeout up to 900 s. A thrown error retries with backoff. | V | .../runtime-reference/async-events-api/ |
| `resources` / `resource:` references | A module `icon` or agent `prompt` can point into a resource as `resource:<key>;<path>`. | V: `forge lint` and `forge deploy` accept it (21 Dec 2026) | .../manifest-reference/resources |
| Module keys | Unique across every module type, functions included: a `function` key that repeats an `action` or `scheduledTrigger` key is a lint error. Function keys carry a `-fn` suffix. | V: `forge lint` (21 Dec 2026) | .../manifest-reference/modules |
| `function.timeoutSeconds` | Only on functions used by `consumer` or `scheduledTrigger`; a `trigger` function keeps the default. | V: `forge lint` (21 Dec 2026) | .../limits-invocation/ |
| `app.rovo` | Required with `rovo:skill` or `rovo:mcp` (enforced from 5 Jan 2027): `tag` (max 8), `description` (max 100), `keywords` (combined max 50). | V: read 21 Dec 2026; `forge lint` clean | .../manifest-reference/#rovo |

## Events (read 19 Nov 2026)

| Event | Fact | Status | Source |
|---|---|---|---|
| `avi:confluence:created:page`, `avi:confluence:updated:page` | Payload has `content.id`, `content.type`, `content.space.id`/`key`, `content.version.number`. Needs `read:confluence-content.summary`. Whether it reaches a Jira-required app is probe 1. | V, probe 1 | .../events-reference/confluence/ |
| `avi:jira:commented:issue` | Fires on new comments. The docs do not show the full payload for JSM requests, so `onCommentEvent` reads `issue.id`, `issue.key` and the project defensively and falls back to a search by key. Public flag is read from the JSM API, not the event (R3). | V, probe 3 | .../events-reference/jira/ |
| `avi:forge:installed:app`, `avi:forge:upgraded:app` | Lifecycle events; used to run migrations early. | V | .../events-reference/life-cycle/ |

## REST (read 19 Nov 2026)

| Endpoint | Used for | Scope | Status | Source |
|---|---|---|---|---|
| `GET /rest/servicedeskapi/request/{key}/comment?public=&internal=&start=&limit=` returns `values`, `isLastPage`; each comment has `id`, `body` (wiki text), `public`, `author.accountId`, `created.iso8601`. **No `author.accountType`**, on the live site or in the OpenAPI `UserDTO` | Indexing replies; dedupe before posting | `read:servicedesk-request` | V (live, 22 Dec) | developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/ |
| `POST /rest/servicedeskapi/request/{key}/comment` with `{ body, public }` | Posting an approved correction as the agent | `write:servicedesk-request` | V | same |
| `GET /rest/servicedeskapi/request/{key}` (`reporter.accountId`) | Telling customer comments from agent comments (D16) | `read:servicedesk-request` | V | same |
| `GET /rest/servicedeskapi/servicedesk?start=&limit=` (`values[].id`, `projectId`, `projectKey`, `projectName`; pages with `isLastPage`) | Settings project list | `read:servicedesk-request` (granular `read:servicedesk:jira-service-management`) | Read 11 Dec 2026; lists only desks the caller can access | developer.atlassian.com/cloud/jira/service-desk/rest/api-group-servicedesk/ |
| `GET /rest/api/3/issue/{key}/comment?startAt=&maxResults=` returns `comments`, `total`; `author.accountType` is `atlassian`, `app` or `customer`; ids equal the service desk comment ids | Telling agents and apps from customers (D23) | `read:jira-work` | V (live, 22 Dec) | dac-static.atlassian.com/cloud/jira/platform/swagger-v3.v3.json |
| `GET /rest/api/3/search/jql?jql=&nextPageToken=&maxResults=&fields=` returns `issues`, `nextPageToken`, `isLast` | Backfill. The old `/rest/api/3/search` is being removed. | `read:jira-work` | V | developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-issue-search/ |
| `GET /rest/api/3/mypermissions?permissions=&projectKey=&issueKey=` returns `permissions.<KEY>.havePermission` | Agent and admin checks. Keys used: `ADMINISTER`, `SERVICEDESK_AGENT`. | `read:jira-work` | V; the `SERVICEDESK_AGENT` key on a real JSM project is probe 3 | developer.atlassian.com/cloud/jira/platform/rest/v3/api-group-permissions/ |
| `GET /wiki/api/v2/pages/{id}?body-format=atlas_doc_format\|storage&version=` with `_links.base`, `webui`, `tinyui` | Reading versions | `read:page:confluence` | V; historical ADF is probe 2 | developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/ |
| `GET /wiki/api/v2/pages/{id}/versions?cursor=&limit=&sort=`; `_links.next` | Ribbon and blame | `read:page:confluence` | V | developer.atlassian.com/cloud/confluence/rest/v2/api-group-version/ |
| `GET /wiki/api/v2/spaces/{id}`, `GET /wiki/api/v2/spaces?limit=&cursor=` | Space keys, settings space list | `read:space:confluence` | V | developer.atlassian.com/cloud/confluence/rest/v2/api-group-space/ |
| `GET /wiki/api/v2/pages/{id}/operations` returns `{ operations: [{ operation, targetType }] }` | "Can this user edit the page" (`operation: update`) | `read:page:confluence` | V; the exact `update` value on a real page is probe 1 | developer.atlassian.com/cloud/confluence/rest/v2/api-group-operation/ |
| HTTP 429 with `Retry-After`, plus 503 under load | Our policy (not from the docs): exponential backoff with 0.7 to 1.3 jitter, 4 attempts, honour `Retry-After`; a POST is retried only when a `Retry-After` header is present | n/a | V (status codes and header) | developer.atlassian.com/cloud/jira/platform/rate-limiting/ |

### Used only by the local seeder (`scripts/seed-site.ts`, basic auth with the owner's API token; not app scopes)

| Endpoint | Fact | Status | Source |
|---|---|---|---|
| `POST /wiki/api/v2/pages` | Body `spaceId`, `status`, `title`, `parentId`, `body` (`representation`, `value`), `subtype`; response has `id`, `version`, `_links`. Scope `write:page:confluence`. | V (19 Nov) | developer.atlassian.com/cloud/confluence/rest/v2/api-group-page/ |
| `PUT /wiki/api/v2/pages/{id}` | Body `id`, `status`, `title`, `spaceId`, `parentId`, `ownerId`, `body`, `version` (`number`, `message`). | V (19 Nov) | same |
| `POST /rest/servicedeskapi/request` | Body `serviceDeskId`, `requestTypeId`, `requestFieldValues`, `raiseOnBehalfOf` (account id), `requestParticipants`, `channel`, `form`, `isAdfRequest`; 201 with `issueId`, `issueKey`. Scope `write:servicedesk-request`. | V (19 Nov) | developer.atlassian.com/cloud/jira/service-desk/rest/api-group-request/ |
| `POST /wiki/rest/api/space` | Body `key`, `name`; needs the Create Space global permission. The v2 `POST /spaces` is limited to sites with role-based access. | V (docs, 22 Dec) | dac-static.atlassian.com/cloud/confluence/swagger.v3.json |
| `POST /rest/api/3/project` | Body `key`, `name`, `leadAccountId`, `projectTypeKey: service_desk`, `projectTemplateKey: com.atlassian.servicedesk:simplified-external-service-desk`, `assigneeType`. | V (docs, 22 Dec) | dac-static.atlassian.com/cloud/jira/platform/swagger-v3.v3.json |
| `POST /rest/servicedeskapi/customer` | Body `displayName`, `email`; 201 with `accountId`. Needs Jira admin. | V (docs, 22 Dec) | developer.atlassian.com/cloud/jira/service-desk/rest/api-group-customer/ |
| `POST /rest/servicedeskapi/servicedesk/{id}/customer` | Body `accountIds`; adds customers to the desk, 204. | V (docs, 22 Dec) | dac-static.atlassian.com/cloud/jira/service-desk/swagger.v3.json |

## Custom UI bridge (`@forge/bridge` 7.3.0, read from the package types 19 Nov 2026)

| API | Fact | Status |
|---|---|---|
| `invoke(key, payload)` | Returns the resolver value, or `{ body, metadata }` when metadata is requested; `src/api.ts` accepts both. | V (types) |
| `view.getContext()` | `moduleKey` routes the single bundle to a surface; `extension` carries `issue` or `content`. | V (types) |
| `view.theme.enable()` | Asks the host to apply the user's light or dark theme; tokens then resolve. Ribbon colours also carry fallbacks. | V (types) |
| `router.open({ target: 'issue', issueKey })` or a URL | Opening requests and articles from the global page. | V (types) |
| `router.navigate(url)` | Same tab; used for the settings link. `router.open` with a URL opens a new window (seen live 22 Dec). | V (live, `open`) |
| `realtime.subscribeGlobal(channel, cb)` | Live progress while a scan runs; the global page also polls every 4 s, so this is an enhancement. | V (types), probe 8 |

### Decisions taken from these facts

- **LLM model ID is discovered at runtime** with `list()`: prefer an active Haiku-class model for
  extraction/rationale and a Sonnet-class model for drafts, cache the choice in KVS for an hour,
  and fall back to rules if none is active. This removes the "model not allowed" risk from a
  hard-coded ID. Probe 5 records the list and latency.
- **Marketplace listing (stretch goal) would have to be paid**, because the app requires Jira and
  optionally uses Confluence. The judge build is unlisted and unlicensed, so this does not affect
  the submission. Recorded in DECISIONS.md.

## Phase 0 probes

The probe app lives in `probes/` (throwaway, not shipped). It records event payloads to KVS and
exposes one web trigger that runs a probe per request and returns JSON.

### Runbook

```bash
nvm use                        # Node 24.22.3 from .nvmrc
cd probes
npx forge register retract-probes
npx forge deploy -e development
npx forge install -e development --site <your-site>.atlassian.net --product jira
npx forge install -e development --site <your-site>.atlassian.net --product confluence
npx forge webtrigger           # prints the probe URL
```

Then, with `URL` set to the printed web trigger URL:

| # | Question | How | Result |
|---|---|---|---|
| 1 | Do Confluence page events reach a Jira-required app, and can it call `requestConfluence` asApp? | Edit any page; `curl "$URL?p=events"`; `curl "$URL?p=confluence&pageId=<id>"` | V (22 Dec 2026): the live app read an edited page from its update event and listed the changed fact in the byline |
| 2 | Historical bodies by version: v2 `?version=N&body-format=atlas_doc_format` vs `storage` vs v1 `status=historical` | `curl "$URL?p=confluence&pageId=<id with 3+ versions>"` | V (22 Dec 2026): the live app read earlier versions of the Refunds page and found the one that introduced the wrong value |
| 3 | Public-only JSM comments; post public vs internal; public flag on `avi:jira:commented:issue` | `curl "$URL?p=jsm&issueKey=<KEY>&post=1"`, then `?p=events` | V (22 Dec 2026): public replies are told apart from internal notes, and an approved correction posts as a public reply. The service desk API omits account types, so they come from the platform comment API (D23) |
| 4 | How shared articles and pasted links look in comment ADF; real tiny-link format | Share an article from the portal and paste links in a comment, then `?p=jsm`; compare `v1.tinyui` from probe 2 with `encodeTinyLink(pageId)` | Partly V (22 Dec 2026): pasted page links, tiny links and smart links in seeded replies all match the article. Sharing from the portal was not tried |
| 5 | Model IDs, JSON reliability, latency, credit cost | `curl "$URL?p=llm"` | Partly V (22 Dec 2026): Forge LLM drafted corrections that passed the check against the article. Latency and credit cost were not measured |
| 6 | `rovo:mcp` deploys; Studio agent sees tools; external client connects after admin toggle | Main app, Phase 4 | Partly V (22 Dec 2026): `rovo:mcp` deploys and the Retract Desk agent runs the same actions. No external client was connected |
| 7 | Migrations, indexes, FULLTEXT, `UUID_TO_BIN`, UNION, query policy | `curl "$URL?p=sql"` | Partly V (21 Dec 2026): all 15 migrations ran on Forge SQL from the install trigger inside the default timeout (`migrations applied: 15` in `forge logs`). Query latency still to measure. |
| 8 | Realtime subscribe from `jira:globalPage` | Main app, Phase 3 | Not checked on its own: the page also refreshes on a timer, so a missed event only delays it |
| 9 | Runs on Atlassian eligibility | `forge deploy` output | V (21 Dec 2026): deploy of 2.0.0 to development reports it eligible for Runs on Atlassian |
| 10 | Name collision for "Retract" on Marketplace | Marketplace search | Checked 11 Dec 2026: no listing named Retract in the top 20 of 431 hits for "Retract" (closest: RestrictPulse, Restriction Cascade); recheck before listing |

## Development site (read 20 Dec 2026)

Provisioned 21 Dec 2026: `one-atlas-m8w1v.atlassian.net`, expires 21 Mar 2027. The app is
registered, deployed to the development environment and installed in Jira and Confluence.
The root tsconfig must not set `noEmit` or `declaration`: the Forge bundler (ts-loader) needs emit,
and declarations land next to the sources.


- `forge site provision` creates one demo site per developer with enterprise editions of Jira,
  Confluence, Jira Service Management and Rovo, active 90 days; `forge install --demo-site` installs
  onto it. Source: developer.atlassian.com/platform/forge/provision-a-demo-development-site/
- The free Cloud Developer Bundle (go.atlassian.com/cloud-dev) has Jira, Confluence and one JSM
  agent, but Codegeist 2026 entrants report no Rovo Chat or agents on it, especially for accounts on
  personal email domains (community.developer.atlassian.com/t/103526, unsolved). Use the demo site.
- `forge login` asks for the account email and an API token created at
  id.atlassian.com/manage-profile/security/api-tokens with "Create API token with scopes", app
  Forge. Source: developer.atlassian.com/platform/forge/getting-started/
- Local note: npm 11 holds back install scripts until approved; `keytar` (keychain) and
  `@forge/cli` are approved in package.json `allowScripts`, otherwise `forge login` cannot store
  the token.

