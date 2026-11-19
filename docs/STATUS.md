# Status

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
