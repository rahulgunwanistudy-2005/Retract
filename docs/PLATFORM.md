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
| `action` | `key`, `name`, `function`, `actionVerb` (GET, CREATE, UPDATE, DELETE, TRIGGER), `description`, `inputs.<name>.{title,type,required,description}`. Handler gets `(payload, context)`; inputs are top-level payload keys; the caller's `accountId` is on the second argument. Inputs are LLM-derived: never use them for authorisation. Agents run from automation rules will not invoke non-GET actions. Return value: any string or JSON, 5 MB max. | V | .../modules/rovo-action/ |
| `llm` | `modules.llm: [{ key, model: [claude] }]`. `chat({ model, messages, max_completion_tokens?, temperature?, top_p?, tools? })`; `list()` returns `{ models: [{ model, status: active\|deprecated }] }`. Some models reject `temperature`/`top_p`; never send both. Adding the module is a major version. Keeps Runs on Atlassian eligibility. | V | .../runtime-reference/forge-llms-api-reference/ |
| `app.compatibility` | One required product, one optional; required product governs install, storage and residency. **Multi-app apps with a required product can only be listed on Marketplace as paid apps.** Cannot remove `compatibility` once deployed. | V | .../platform/forge/app-compatibility/ |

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
| 1 | Do Confluence page events reach a Jira-required app, and can it call `requestConfluence` asApp? | Edit any page; `curl "$URL?p=events"`; `curl "$URL?p=confluence&pageId=<id>"` | VERIFY |
| 2 | Historical bodies by version: v2 `?version=N&body-format=atlas_doc_format` vs `storage` vs v1 `status=historical` | `curl "$URL?p=confluence&pageId=<id with 3+ versions>"` | VERIFY |
| 3 | Public-only JSM comments; post public vs internal; public flag on `avi:jira:commented:issue` | `curl "$URL?p=jsm&issueKey=<KEY>&post=1"`, then `?p=events` | VERIFY |
| 4 | How shared articles and pasted links look in comment ADF; real tiny-link format | Share an article from the portal and paste links in a comment, then `?p=jsm`; compare `v1.tinyui` from probe 2 with `encodeTinyLink(pageId)` | VERIFY |
| 5 | Model IDs, JSON reliability, latency, credit cost | `curl "$URL?p=llm"` | VERIFY |
| 6 | `rovo:mcp` deploys; Studio agent sees tools; external client connects after admin toggle | Main app, Phase 4 | VERIFY |
| 7 | Migrations, indexes, FULLTEXT, `UUID_TO_BIN`, UNION, query policy | `curl "$URL?p=sql"` | VERIFY (design assumes no FULLTEXT) |
| 8 | Realtime subscribe from `jira:globalPage` | Main app, Phase 3 | VERIFY |
| 9 | Runs on Atlassian eligibility command | `npx forge eligibility --help` after login | VERIFY |
| 10 | Name collision for "Retract" on Marketplace | Marketplace search | VERIFY |
