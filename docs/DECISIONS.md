# Decisions

Each entry: date, decision, why, what would change it.

## D1 (19 Nov 2026): Start the engine before Phase 0 probes
The machine has no Forge CLI login and no dev site yet, and Phase 0 needs both. The engine package has
no platform dependency, so it starts on day 1. Probes run as soon as the site and login exist.

## D2 (19 Nov 2026): npm workspaces, not pnpm
Forge's bundler and `forge deploy` resolve from the app root `node_modules`; npm workspaces hoist
cleanly into it with no extra config. Fewer moving parts for judges who clone the repo.

## D3 (19 Nov 2026): Engine is ESM TypeScript, tested with vitest, built with tsc
Strict TypeScript (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`). No runtime
dependencies except `zod` for LLM output validation, so the Forge bundle stays small.

## D4 (19 Nov 2026): Value keys are strings with a fixed grammar
`kind:payload[:qualifier]`, for example `dur:P14D`, `dur:P10BD`, `money:USD:49.00`, `pct:20`,
`qty:user:5`, `date:2026-11-12`, `ver:2.3.0`, `tier:premium`, `url:...`, `email:...`, `phone:...`.
Qualifiers (`max`, `min`, `range`) are appended as `@max` etc. so "up to 30 days" (`dur:P30D@max`)
and "30 days" stay comparable by stripping the qualifier when needed. String keys index cleanly in
Forge SQL (`comment_value.value_key`) with an equality lookup.

## D5 (19 Nov 2026): Matching tiers are computed by a pure function over a feature vector
`scoreCandidate(features, thresholds) -> {tier, score, reasons}`. The same function runs in the
backend, the eval script, and the bench, so eval numbers describe exactly what ships.

## D6 (19 Nov 2026): Tier on weighted subject-term coverage; BM25 is a ranking feature
The first eval run tiered on BM25 normalised against an ideal document. Probable recall was 25%:
a rare modifier in the subject ("full" in "full refund") dominated the ideal score, so comments
that said "refund ... 30 days" scored low. Two changes fixed it without hurting precision:
- The head noun of the subject run weighs 1; modifiers and heading terms weigh 0.5.
- `subject_score` is the weighted share of subject terms present (no IDF). `subject_bm25` is still
  computed from `comment_term`/`term_stat`, stored in `features_json`, and used to order results.
Coverage is also easier to explain in the evidence card ("mentions refund, not window").

## D7 (19 Nov 2026): Thresholds theta1 = 0.4, theta2 = 0.5, k = 8
`eval/tune.ts` (constrained grid search) and `eval/sweep.ts` show a Probable plateau for theta1 in
[0.3, 0.5] at theta2 = 0.5, k = 8; 0.2 admits a false alarm ("reset passwords for 5 users") and 0.55
drops recall to 6/15. theta1 is set to the middle of the plateau for margin.
**Caveat, stated everywhere we quote numbers:** the eval set is the demo scenario (54 comments,
hand-written by the developer, same person who wrote the matcher). It is a regression gate, not a
benchmark. A held-out set written by someone else is on the Phase 5 list.

## D8 (19 Nov 2026): A third candidate source (subject terms) feeds the Possible tier
The prompt lists two candidate lookups (page links, old value). Possible ("subject only, no
value or link evidence") can never be reached from those two, so candidate generation also
looks up primary subject terms in `comment_term` inside the window, capped at 500 rows.

## D9 (19 Nov 2026): The seeder relies on real posting order, not backdated timestamps
Jira and Confluence stamp comments and versions with server time; they cannot be backdated.
The seeder therefore posts in scenario order (articles v1, "before" comments, Refunds v2,
"wrong" comments), and the wrong window falls out of real timestamps. The offline eval replays
the same order with synthetic timestamps.

## D10 (19 Nov 2026): The tagline number must come from a real run
The prompt's tagline says "37 customers". In the seeded scenario, 37 comments land in the wrong
window, but only 22 are Exact or Probable exposures (plus 4 held as Possible). The README, video
and Devpost will quote the number the product actually shows on the recorded run.

## D11 (19 Nov 2026): Discover the Forge LLM model at runtime
`@forge/llm` exposes `list()`. The backend picks an active model by family and caches the choice,
instead of hard-coding an ID that may be renamed or deprecated ("model not allowed").

## D12 (19 Nov 2026): Marketplace, if pursued, is a paid listing
Docs: multi-app apps with a required product can only be listed as paid apps. The judge build is
an unlicensed, unlisted app ID shared by installation link, so the submission is unaffected.

## D13 (19 Nov 2026): Pin Node 24.22.3
Forge CLI 15.1.0 refuses Node 24.19. `.nvmrc` pins 24.22.3 (installed via nvm, not the system default).

## D14 (19 Nov 2026): Idempotent sends without relying on comment properties
Sending is guarded twice. The exposure row moves `approved -> sending` with a compare-and-set, so
two clicks or two tabs cannot both post. Before posting, the request's comments are read and a
comment with the exact draft text created since the exposure was last touched counts as already
sent. A reconcile job settles rows left in `sending` for 5+ minutes: it marks them sent if the
comment exists, otherwise returns them to `approved` (never re-sent automatically). Comment
properties (a hidden marker) would be tidier, but the JSM create-comment endpoint documents only
`body` and `public`, and the docs page for Jira comment properties on create could not be
confirmed, so the design does not depend on them.

## D15 (19 Nov 2026): Corrections are posted as the approving agent
Sends run `asUser` inside the resolver call the agent triggers, in batches of at most 10 (the UI
loops), so the customer sees the agent's name, not an app. Background jobs never post. Rovo and
MCP actions can stage (approve-ready drafts) but never send.

## D16 (19 Nov 2026): Author kind from what the JSM comment API exposes
A comment is an agent's when its author is a licensed (`atlassian`) account other than the
request's reporter; the reporter and portal-only (`customer`) accounts are customers; `app`
accounts are apps. Agent-authored comments keep +-240-char evidence windows; customer comments
keep no text. Probe 3 checks this against real requests (participants who are licensed users are
the known edge case; they would be treated as agents and are rare on a service desk).

## D17 (19 Nov 2026): One draft per retraction, no customer names
Retract never stores customer names, so the draft greets without a name and is the same for
every request in a retraction; one LLM call per retraction instead of one per customer. The agent
can personalise any draft before approving it.

## D18 (19 Nov 2026): Customer-written comments are not indexed at all
Only comments told on the organisation's behalf (agent, app, automation; `isToldByUs` in the
engine) can be exposures, so only those are indexed. Customer comments used to get a metadata row
plus terms and values for corpus statistics; now nothing about them is stored, not even terms.
The offline eval is unchanged by this (same tiers, same misses), and the in-memory index applies
the same rule so the eval and the SQL path cannot drift apart.

## D19 (19 Nov 2026): Batched index writes for new comments
Indexing one comment took about six single-row statements; against local TiDB that is roughly 9
comments per second, which would make a 20,000-comment backfill take over half an hour.
`insertNewComments` writes up to 50 new comments in one statement per table. Changed or deleted
comments still go through the per-comment path, which removes children and keeps statistics exact.
`rebuildStats` now runs after the daily retention purge so any drift from an interrupted batch is
repaired within a day.

## D20 (19 Nov 2026): Latency work, and what the local numbers can and cannot show
The first 20,000-reply run of `scripts/bench.ts` missed both targets (candidates p95 768 ms against
300 ms; rescan p50 13.6 s against 3 s). Profiling found two real causes, both fixed:
`sentCommentIds` scanned the whole exposure table (now `idx_exposure_sent`, migration v015), and
`loadCandidates` made its document, link and term-frequency queries one after another in chunks of
200 (now concurrent, chunks of 1,000). After the fixes the committed run in BENCH.md meets both
targets (candidates p95 218 ms, rescan p95 1,288 ms) and EXPLAIN shows only index range scans and
batched point gets.

The same queries varied by up to 30 times between identical runs because local TiDB shares a small
Docker VM with unrelated containers, so BENCH.md records a `SELECT 1` round trip next to the results
to show how loaded the machine was. Local numbers prove the query plans are sound; they do not
predict Forge SQL, which is remote and has per-query limits. The benchmark gets rerun against Forge
SQL (probe 7) once the app is deployed, and the submission quotes whichever number is worse.

## D21 (22 Dec 2026): The seeder makes its own space, project and customers
The first live run failed on the demo site's sample project: it has the `customer_service` type, and
creating a request there returns 400, "Customer request type field is not attached to screen".
Asking people to find a desk id and a suitable request type id is also the hardest step in the judge
guide. The seeder now creates a space and a customer support project from Atlassian's own template,
picks a request type that needs only Summary and Description, and adds ten invented customers at
example.com, which receives no mail. `raiseOnBehalfOf` takes the account id those calls return.
Existing spaces and desks can still be named.

## D22 (22 Dec 2026): Inline styles are allowed in Custom UI
Atlaskit primitives write their spacing styles at run time. Forge's default content policy blocks
that, so the deployed pages rendered with no gaps although the local build looked right. The
manifest now allows `unsafe-inline` for styles only; scripts keep the default policy, and the app
stays eligible for Runs on Atlassian.

## D23 (22 Dec 2026): Account types come from the platform comment API
The first live backfill read 54 requests and indexed nothing. The service desk comment API returns
authors without `accountType`, so D16's rule saw no agents and, by design, skipped every reply. The
simulated site had copied the assumed field, which is why the tests passed. The indexer now also
reads `/rest/api/3/issue/{key}/comment`, which carries the type for the same comment ids under a
scope the app already holds, and the simulated site returns exactly what the real one does. An
author whose type is still unknown is skipped: missing a reply is better than calling a customer's
own words something we told them.

## D24 (22 Dec 2026): Rovo actions take the caller from `context.principal`
The first live question to the agent failed. Resolvers receive `accountId` at the top level of the
context; plain functions, which is what actions are, receive `context.principal.accountId`. The
action wrapper read the resolver's field, found nobody and refused, for all five actions and so for
the MCP tools. It refused rather than running without a user, which is the behaviour we want, but
it logged nothing. The lookup now follows the documented shape and has a test, and action failures
are logged by class.
