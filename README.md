# Retract

When a knowledge base article turns out to have been wrong, Retract finds the customers your
agents told the wrong thing, and helps you correct it with them.

A support team fixes a Confluence article: refunds are available within 14 days, not 30. The
article is right now, but for three weeks agents quoted it to customers in Jira Service Management,
and those customers still believe the old answer. Retract closes that gap:

1. **Classify the change.** In the article's byline, the editor sees each fact that changed and
   says whether it was wrong or whether the policy changed. Only corrections go further.
2. **Find the wrong window.** Retract walks the page history to the version that first published
   the wrong value. That is when the article started misleading people.
3. **Find who was told.** It searches agent replies from inside that window and sorts them:
   - **Exact match**: linked or quoted the article and stated the wrong value.
   - **Likely match**: stated the wrong value about the same subject.
   - **Possible match**: talked about the subject without the value, for a person to decide.

   Each match shows the words the agent used.
4. **Correct it, with a person in the loop.** Retract drafts a correction for each match. An agent
   reviews, edits if needed, approves and sends. It posts as that agent, once, and audits every
   step. Nothing reaches a customer without a person's approval.

![Retract on a live site: the article is corrected, 21 requests are found, one correction is approved and sent, and Rovo checks the next reply](docs/media/retract-live.gif)

![The Wrong Window ribbon: article versions, the time the article was wrong, and a tick for each of the 21 requests that got the old answer](docs/images/wrong-window.png)

![The Confluence byline popup asking whether a changed fact was wrong or the policy changed](docs/images/was-it-wrong.png)

Rovo gets the same knowledge. The **Retract Desk** agent and the `retract-guard` skill check a
draft reply against corrected facts before it is sent, and the tools are available to external
agents through Rovo MCP.

![Retract Desk in Rovo flagging "30 days" in a draft reply and giving the current value](docs/images/rovo-check.png)

## Built on Atlassian

- Forge app, Jira required, Confluence optional. Runs on Atlassian: no external egress.
- Forge SQL for the index, Forge LLM for optional wording help, async events for background work.
- Works without the model: tiers come from a rule engine; the model only helps pair reworded
  sentences and word drafts, and every draft is checked against the article before use.
- Permission-aware: people see only what they could see in Jira and Confluence. See
  [docs/PRIVACY.md](docs/PRIVACY.md).

## Results

All figures come from scripts in this repository.

- **Offline eval** (`npm run eval`): on the seed scenario, Exact precision and recall are 100%
  (11 of 11), Likely precision is 100% with recall 14 of 15, and there are no false alarms. The
  scenario was written and labelled by the developer, so treat it as a regression gate, not an
  independent benchmark (D7 in [docs/DECISIONS.md](docs/DECISIONS.md)).
- **Live site** (22 December 2026): the same scenario posted to a real Atlassian site gave 10 exact,
  11 likely and 4 possible matches, the tiers the offline eval predicts. It was run twice, once on
  the development version and once on production, with the same result.
- **Scale** (`npm run bench`): timings at 20,000 agent replies against TiDB are in
  [docs/BENCH.md](docs/BENCH.md).
- **Tests**: 221 engine tests, plus repository, platform and end-to-end service tests against TiDB
  and a simulated Atlassian site. The end-to-end suite checks that the database path produces
  exactly the tiers the offline eval produces.

## Repository

| Path | What |
|---|---|
| `packages/engine` | Pure TypeScript engine: diffing, claims, blame, values, scoring, drafts |
| `src/` | Forge backend: repositories, platform clients, services, resolvers, triggers, actions |
| `static/app` | Custom UI (React, Atlaskit) for all four surfaces |
| `rovo/`, `skills/`, `agent-skills/` | Rovo agent prompt and the `retract-guard` skill |
| `seed/`, `eval/` | Demo scenario and the offline evaluation |
| `scripts/bench.ts` | Scale benchmark |
| `test/` | Backend tests |
| `docs/` | [Architecture](docs/ARCHITECTURE.md), [privacy](docs/PRIVACY.md), [platform facts](docs/PLATFORM.md), [decisions](docs/DECISIONS.md), [design](docs/DESIGN.md), [copy](docs/COPY.md), [status](docs/STATUS.md) |

## Develop

Requirements: Node 24.22.3 (`.nvmrc`), Docker for TiDB.

```bash
npm install
```

```bash
docker run -d --name retract-tidb -p 4000:4000 pingcap/tidb:v8.5.1
```

```bash
npm test
```

```bash
npm run eval
```

```bash
npm run bench
```

```bash
npm run build
```

## Deploy

You need an Atlassian site with Jira Service Management and Confluence, and the Forge CLI logged in
with your own API token (`npx forge login`).

```bash
npx forge register retract
```

```bash
npm run build && npx forge deploy -e development
```

```bash
npx forge install -e development --site <your-site>.atlassian.net --product jira
```

```bash
npx forge install -e development --site <your-site>.atlassian.net --product confluence
```

Then, as a Jira admin, open Retract's settings page (the app's **Configure** link in Jira's app
management), choose the knowledge base spaces and service projects to watch, save, and select
**Index past replies**.

## License

MIT
