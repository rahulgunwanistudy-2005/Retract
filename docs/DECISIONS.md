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
