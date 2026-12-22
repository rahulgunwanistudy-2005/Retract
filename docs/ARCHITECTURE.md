# Architecture

Retract is one Forge app with Jira as the required product and Confluence as the optional one. It
has no external egress: storage is Forge SQL and the Forge key-value store, models come from the
Forge LLM API, and the UI is a single Custom UI bundle.

```
 Confluence edit ──► trigger (page events) ──► queue ──► ingest ──► claim_change (pending)
                                                                         │
           editor clicks "It was wrong" in the byline ◄──────────────────┘
                              │
                              ▼
                    retraction ──► queue ──► scan ──► exposure rows (exact / probable / possible)
                                                               │
 JSM comment ──► trigger ──► queue ──► index-issue             ▼
 admin backfill ──► queue ──► backfill steps         agent reviews on the global page or the
                     │                               request panel, approves, sends (as the agent)
                     ▼
             comment index (agent replies only)
```

## Layers

| Layer | Path | Depends on | Notes |
|---|---|---|---|
| Engine | `packages/engine` | nothing | Pure TypeScript. Normalises ADF and storage format, diffs versions, extracts claims and values, blames a claim to the version that introduced it, indexes comments, scores and tiers exposures, drafts and lints corrections. 221 tests, property tests for value keys. Works without any model. |
| Repositories | `src/db` | engine types | SQL for each table. One statement per call, no foreign keys, no AUTO_INCREMENT, an index for every query path. Tested against TiDB (`test/repositories.test.ts`). |
| Platform | `src/platform` | nothing Forge-specific except the adapters | REST clients for Confluence v2, JSM and Jira with retry and backoff, model discovery, settings schema, key-value and realtime interfaces. Forge adapters (`forge-*.ts`) are the only files that import `@forge/*`. |
| Services | `src/services` | engine, repositories, platform | Ingest, scan, index, backfill, approve and send, reconcile, check-claim, permissions, and the API the resolvers and actions call. Everything takes a `Deps` object, so tests run the same code against TiDB and a fake site (`test/services.test.ts`). |
| Forge glue | `src/forge` | services | Resolvers, triggers, queue consumer, scheduled jobs and Rovo actions. Thin: parse the event, take the account id from the context, call a service. |
| UI | `static/app` | `@forge/bridge`, Atlaskit | One bundle that renders the surface for the module key it was opened from. |

## Modules

| Module | Key | Purpose |
|---|---|---|
| `jira:globalPage` | `retract-home` | Corrections list, Wrong Window ribbon, review and send |
| `jira:issuePanel` | `retract-request-panel` | Outdated facts this request was told, with the draft |
| `jira:adminPage` | `retract-settings` | Spaces, projects, drafting, retention, backfill, audit export |
| `confluence:contentBylineItem` | `retract-byline` | Editor classifies each changed fact |
| `trigger` | `page-events`, `comment-events`, `lifecycle` | Page created or updated, comment added, app installed or upgraded |
| `consumer` | `retract-jobs-consumer` | All background work, one queue |
| `scheduledTrigger` | `daily-maintenance`, `hourly-maintenance` | Retention and statistics daily; settle interrupted sends hourly |
| `action` | `check-claim`, `list-retractions`, `get-exposures`, `explain-retraction`, `stage-correction` | Rovo and MCP tools |
| `rovo:agent` | `retract-desk` | Answers agents' questions about corrected facts |
| `rovo:skill` | `retract-guard` | Checks a reply against corrections before it is sent |
| `rovo:mcp` | `retract-mcp` | The same tools for external agents |
| `llm` | `retract-llm` | Claim pairing, fact judgement, draft wording |
| `sql` | `main` | The database |

## Background work

Triggers do almost nothing: they turn the event into a job on the `retract-jobs` queue. Each job
checks that its space or project is opted in before reading anything. The consumer runs one job per
event:

| Job | Does | Re-queues |
|---|---|---|
| `ingest` | Reads the new page version, diffs it against the last ingested version, extracts changed facts, blames each one, suggests correction or change, stores pending fact changes | No |
| `scan` | Collects candidates with three indexed lookups (link to the page, old value, subject terms) inside the wrong window, scores each, writes exposures, drafts one correction | No |
| `index-issue` | Reads a request's comments, indexes agent replies, removes deleted ones | No |
| `backfill` | Indexes 25 requests from the opted-in projects, stores its cursor | Yes, until done |
| `retention` | Deletes 500 expired replies | Yes, until done, then recounts statistics |
| `reconcile` | Settles sends left in `sending` for five minutes | No |

Transient failures (HTTP 429 and 5xx) are rethrown so the queue retries with backoff; anything else
is recorded on the job and logged by class only.

## Matching

Candidate generation never scans the table. It unions three indexed lookups, each capped and each
limited to the wrong window: comments linking the article (`comment_link`), comments stating the
old value (`comment_value`), and comments sharing the subject's primary terms (`comment_term`).
Corrections Retract posted itself are removed. Scoring is in the engine:

- **Exact**: linked or quoted the article and stated the old value.
- **Likely** (`probable`): stated the old value with enough subject overlap (BM25 over the subject
  terms).
- **Possible**: discussed the subject strongly without the value; held for a person to decide and
  never drafted automatically.

Internal notes, replies outside the window, replies that already give the new value, and anything
not written on the organisation's behalf are excluded with a recorded reason. `docs/BENCH.md` has
the timings at 20,000 replies.

## Sending

Approving moves an exposure to `approved`. Sending runs in the resolver the agent's click calls, as
that agent, at most 10 per call (the UI loops):

1. compare-and-set `approved -> sending`, so two clicks cannot both post;
2. read the request's comments and treat an identical comment posted since the exposure was last
   touched as already sent;
3. post the comment with the configured visibility;
4. record the comment id and move to `sent`, or move to `failed` with the HTTP status.

The hourly reconcile settles rows stuck in `sending` without ever posting (D14).

## Permissions

| Action | Requires | Checked by |
|---|---|---|
| Open the global page, request panel | Service desk agent on at least one project; list filtered per project | `requireAnyAgent`, `isAgentFor` (`mypermissions`) |
| See article text and history | View the page | `canViewPage` as the user |
| Classify a fact change | Edit the page | `/pages/{id}/operations` as the user |
| Approve, edit, dismiss, send | Service desk agent on the request's project | `requireAgentFor` |
| Settings, backfill, audit export | Jira admin | `requireAdmin` |
| Rovo and MCP actions | Same as the UI; inputs never grant access | Account id from the invocation context only |

## Testing

| Suite | Runs against | Count |
|---|---|---|
| `packages/engine/test` | Nothing | 220 |
| `test/repositories.test.ts` | TiDB in Docker | 6 |
| `test/platform.test.ts` | Fake transport | 17 |
| `test/services.test.ts` | TiDB and a fake Atlassian site | 16 |
| `eval/offline.ts` | The seed scenario | Precision and recall per tier |
| `scripts/bench.ts` | TiDB, synthetic replies | Timing |

The services suite drives the seed scenario end to end and asserts that the SQL path produces
exactly the tiers the offline eval produces.
