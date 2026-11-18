# Status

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
