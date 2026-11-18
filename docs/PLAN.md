# Retract: build plan

Owner: sole engineer. Living document, updated at every phase gate.

## Restated understanding

Retract is a Forge app (Jira required, Confluence optional) for support teams. When a Confluence
knowledge-base article is edited, Retract extracts the factual claims that changed, asks the editor
whether the edit is a **correction** (old text was wrong) or a **change** (old text was right until
now), and for corrections:

1. works out when the wrong claim first appeared (claim blame over page history);
2. finds every public, agent-authored JSM comment that passed the wrong claim to a customer inside
   that window (link evidence, value evidence, subject evidence);
3. tiers each exposure (Exact / Probable / Possible) with stored, rendered evidence;
4. drafts a correction per exposure and sends nothing until a human approves;
5. exposes `check-claim` and friends to Rovo and to external agents through `rovo:mcp`.

The engine (normalise, diff, value keys, claim extraction, blame, scoring, tiering, draft lint) is a
pure TypeScript package with no Forge imports, and produces correct Exact and Probable tiers without
any LLM call. The LLM only improves pairing, suggestions and draft wording.

## Hard dates

| Date | Milestone |
|---|---|
| 19 Nov 2026 | Repo created, engine work starts (Phase 0 blocked on dev site + Forge login) |
| 19 Dec 2026 | Internal code freeze |
| 21 Dec 2026 | Submit (one day buffer) |
| 22 Dec 2026 12:00 PT | Devpost closes |

## Open risks (ranked)

| # | Risk | Impact | Fallback |
|---|---|---|---|
| R1 | Confluence events may not reach a Jira-required multi-app | Core trigger missing | Flip required/optional; or hourly CQL `lastmodified` reconcile as primary path |
| R2 | Historical page bodies unreliable in ADF for old versions | Blame and diff break | Use storage format for history and a storage-to-blocks normaliser |
| R3 | Public vs internal JSM comment flag not on the comment event | Customer exposure mis-tiered | Fetch via servicedeskapi `public` field on ingest |
| R4 | Forge LLM model ID / JSON reliability / credit cost | LLM features degrade | Engine already works without LLM; deterministic templates |
| R5 | `rovo:mcp` preview behaviour, admin toggle | Bonus prize at risk | Rovo actions still work in-product; document the toggle |
| R6 | Forge SQL query-policy rejects our query shapes | Candidate generation slow | Inverted index tables already avoid FULLTEXT; split queries |
| R7 | Rate limits during backfill on large JSM projects | Slow first run | Token bucket + resumable cursor in `job` |
| R8 | Judge site has no seeded JSM data | Demo path empty | Seeder creates requests through public APIs |
| R9 | ECO-1503 fullPage bug | Surfaces fail to render | Already designed around: globalPage/adminPage/panels |

## Day plan

| Days | Dates | Phase | Gate |
|---|---|---|---|
| 1-2 | 19-20 Nov | 0 Probes (needs dev site) + engine scaffolding in parallel | Every probe recorded in PLATFORM.md |
| 3-8 | 21-26 Nov | 1 Engine | Fixtures pass, offline eval meets targets, coverage >= 90% |
| 9-13 | 27 Nov-1 Dec | 2 Platform wiring | Real edit produces a correctly tiered retraction via debug resolver |
| 14-20 | 2-8 Dec | 3 UI | Every state screenshotted in both themes, axe clean |
| 21-23 | 9-11 Dec | 4 Agents + MCP | check-claim correct on 20 sentences |
| 24-27 | 12-15 Dec | 5 Hardening | Two clean installs from JUDGE_GUIDE only |
| 28-32 | 16-21 Dec | 6 Submission | Video, README, Devpost, install link |

Because Phase 0 needs a live site and an authenticated Forge CLI, the engine (Phase 1) is started on
day 1: it has no platform dependency, and pulling it forward de-risks the schedule.

## Spare-time priority

eval quality, then judge install robustness, then UI polish, then video.
