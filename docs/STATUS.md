# Status

## 22 Dec 2026

**The whole flow has run on the live site** (development 2.10.0): seed, index, ingest from a page event,
classify, wrong window, scan, AI draft, approve, send, request panel, Rovo agent, audit export.
- Seeded Refunds correction: 10 exact, 11 likely, 4 possible from 35 candidates. These are the
  tiers the offline eval predicts for the same scenario.
- One correction approved and sent as the signed-in agent; the new comment was re-indexed within
  seconds. The rest are left as drafts.
- "The policy changed" on Support hours records the decision and starts nothing.
- Retract Desk answers "was this customer told anything outdated" for the open request, and flags
  "30 days" in a draft reply with the current value and the article.
- Found and fixed on the live site: collapsed spacing (D22); a sample project the seeder could not
  use (D21); nothing indexed because the service desk API omits account types (D23); every Rovo
  action refused because the caller was read from the wrong field (D24); a byline that ignored
  pages edited before setup; a time range whose second value was named after its time zone.
- Not verified live: `rovo:mcp` from an external client (needs an admin toggle), the benchmark on
  Forge SQL, and the last six Plan limits replies, which a dropped connection left unposted.
- Tests: engine 221, backend 47, UI 4.

- **Production** (2.0.0, eligible for Runs on Atlassian) is installed on the demo site in Jira and
  Confluence and has run the whole flow on a second copy of the scenario: 54 agent replies indexed,
  10 exact, 11 likely and 4 possible matches, one correction approved and sent, the request panel
  showing it as sent, and Retract Desk flagging "30 days" in a draft reply.

- The installation link is on (sharing with anyone) and offers Jira and Confluence.

**Next:** report stored account ids to Atlassian weekly (see [PRIVACY.md](PRIVACY.md)).

## 21 Dec 2026

**Deployed.** Logged in, demo site provisioned (`one-atlas-m8w1v.atlassian.net`), app registered,
`forge lint` clean, deployed to development and installed in Jira and Confluence.
- First lint found 9 errors, all fixed: function keys repeated action and scheduled trigger keys;
  the install trigger function set a timeout it may not have; `app.rovo` metadata added.
- The bundler needed emit, so `noEmit` and declarations are off in the root tsconfig (typecheck
  still passes `--noEmit`).
- Install ran all 15 migrations on Forge SQL. Deploy reports the app eligible for Runs on Atlassian.
- Tests: engine 220, backend 43, UI 4.

**Next:** sign in to the site, open the surfaces, probes 1 to 8, seed the demo scenario, judge
guide walk-through, bench on Forge SQL, video, Devpost (closes 22 Dec 12:00 PT).

## 11 Dec 2026

**Everything that can be done without a site is done. Code freeze is 19 Dec.**
- Accessibility: `static/app/test/a11y.test.tsx` renders all four surfaces against the demo
  fixture and runs axe-core. It found surfaces without a `main` landmark and a skipped heading level
  on the global page; both are fixed and the four checks pass. Colour contrast cannot be computed in
  jsdom, so that rule relies on Atlassian design tokens.
- Benchmark at 20,000 agent replies meets both targets locally (candidates p95 218 ms, rescan p95
  1,288 ms; BENCH.md, D20). To be rerun on Forge SQL.
- Seeder and judge guide written; the seeded data reproduces the offline eval tiers exactly in
  `test/seed.test.ts`.
- Platform facts: the JSM service desk list endpoint is now read in the docs, and no Marketplace app
  is named Retract (PLATFORM.md). Probes 1 to 9 still need a site.
- Tests: engine 220, backend 43 (TiDB v8.5.1), UI 4. Strict typecheck clean across all packages.

**Blocked on the account owner, in this order:**
1. `npx forge login` with an Atlassian API token (Forge CLI 15.1.0 is installed; 16.1.0 is out).
2. No separate site is needed: `forge site provision` creates a demo site with JSM, Confluence
   and Rovo (PLATFORM.md, Development site).
3. Then: `forge lint`, `forge register`, `forge deploy`, `forge install` for Jira and Confluence,
   probes 1 to 9, `npm run seed`, a walk through JUDGE_GUIDE.md, the bench on Forge SQL, and the
   demo video.

## 19 Nov 2026 (day 1, later)

**Phases 2 and 3 (platform wiring, UI): code complete and tested locally; not yet deployed.**
- Forge SQL schema (14 tables), repositories, REST clients with retry and backoff, model discovery,
  settings, services (ingest, classify, scan, index, backfill, approve, send, reconcile, retention,
  check-claim), resolvers, triggers, queue consumer, scheduled jobs, five Rovo actions, the Retract
  Desk agent, the `retract-guard` skill and `rovo:mcp`.
- Backend tests: 43 against TiDB v8.5.1 and a simulated Atlassian site, including an end-to-end
  run of the seed scenario whose SQL tiers match the offline eval exactly, idempotent sends,
  failure and retry, reconcile, permission filtering and retention. Engine: 220 tests.
- Custom UI for all four surfaces (global page with the Wrong Window ribbon, request panel,
  Confluence byline, admin settings), checked in light and dark against a local bridge stub.
- Privacy tightened: customer-written comments are no longer stored in any form (D18); settled
  exposures drop quoted evidence after the retention period.
- Indexing writes are batched (D19); `scripts/bench.ts` measures candidate generation and a full
  rescan at 20,000 replies (results in BENCH.md).
- Docs: ARCHITECTURE, PRIVACY, PLATFORM (REST, events, bridge with sources), README.

**Still blocked on the account owner:** `npx forge login` with their API token, a dev site with
JSM, Confluence and Rovo, then `forge lint`, deploy, and probes 1 to 10. Until then nothing has run
on a real site; every platform fact marked VERIFY in PLATFORM.md is still open.

**Next without a site:** demo seeder (`seed/scenario.ts` through public APIs, in posting order) and
JUDGE_GUIDE once the seeder's create endpoints are verified in the docs; accessibility pass (axe) on
the four surfaces.

## 19 Nov 2026 (day 1)

**Phase 1 (engine): functionally complete, ahead of schedule.**
- `packages/engine`: ADF and storage normalisers, value keys, block/sentence diff, rule-first
  claim extraction, claim blame, correction/change suggestion, link parsing (incl. tiny links),
  comment indexing, scoring and tiers, in-memory matcher, draft template and lint, LLM contracts.
- 219 tests (vitest + fast-check), strict TypeScript, coverage 99.6% lines / 89% branches.
- Offline eval on the demo scenario (`npx tsx eval/offline.ts`): Exact precision 100%, Probable
  precision 100% and recall 14/15 (93%), no false alarms. Caveat in DECISIONS.md D7: the eval set is
  hand-written by the developer; it is a regression gate, not a benchmark.
- Remaining for the Phase 1 gate: golden fixtures from real site ADF (needs probes 2 and 4),
  LLM fallback wiring tested against the real model (probe 5).

**Phase 0 (probes): code ready, blocked on access.**
- Probe app written and typechecked (`probes/`), runbook in PLATFORM.md.
- Blocked on: `forge login` (needs an Atlassian API token, which only the account owner can enter)
  and a dev site with Jira Service Management, Confluence and Rovo.
