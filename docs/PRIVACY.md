# Privacy and data handling

Retract runs entirely on Atlassian's Forge platform. It declares no `permissions.external`, so it
cannot send data anywhere outside Atlassian. Everything it stores lives in the app's Forge SQL
database and Forge key-value store for the installation, which Forge deletes when the app is
uninstalled and which follows the data residency of the required product (Jira).

This page lists every kind of data Retract stores, why, and for how long. The schema is in
`src/db/schema.ts`; the indexing rules are in `src/services/comments.ts`.

## What is read

| Source | When | As whom |
|---|---|---|
| Confluence page bodies and version history | A page in an opted-in space is created or edited | The app, only for spaces an admin opted in |
| Confluence page bodies and versions for the ribbon and byline | A user opens a Retract surface | That user, so page restrictions apply |
| JSM request comments | A comment is added or edited, or an admin runs a backfill | The app, only for service projects an admin opted in |
| JSM comments before posting a correction | An agent sends an approved correction | That agent |

## What is stored

| Data | Contents | Why | Kept |
|---|---|---|---|
| Article snapshots (`page_snapshot`) | Block structure and text of each ingested article version | To diff versions and find when a fact first appeared | Until uninstall |
| Fact changes (`claim_change`) | The old and new sentence from the article, the values, who classified it | The editor's decision and the correction's source | Until uninstall |
| Agent reply index (`comment_doc`) | Request key, comment id, author account id, author kind, public or internal, an 8-character body hash, and up to a few windows of at most 240 characters either side of each value (or the opening 240 characters) | Evidence an agent can read before approving | Admin setting, 30 to 1,095 days (default 365) |
| Term and value index (`comment_term`, `comment_value`, `comment_link`) | Lower-cased words with counts, normalised values with the matched text (for example "30 days"), linked page ids | Finding replies that repeated a wrong fact | Same as the reply index |
| Corpus statistics (`term_stat`, `corpus_stat`) | Word document counts | Ranking | Recomputed daily |
| Exposures (`exposure`) | Request key, comment id, tier, score, reasons, a copy of the evidence windows, the draft correction, decision, decider's account id, the id of the posted comment | Review, approval and an idempotent send | Evidence is removed once the decision is final (sent or dismissed) and the reply is older than the retention period; the rest stays for the audit trail |
| Audit log (`audit_event`) | Who did what and when: classifications, approvals, edits, dismissals, sends, backfills | Accountability; admins can export it as CSV | Until uninstall |
| Settings (key-value store) | Opted-in spaces and projects, thresholds, retention, tone, reply visibility | Configuration | Until uninstall |
| LLM caches (key-value store) | The chosen model id; per-sentence judgements on article text, keyed by a hash | Fewer model calls | Model id one hour; judgements until uninstall |

### Personal data

Retract does store some personal data: the Atlassian account ids of people who edit articles, reply
to requests and make decisions, and short pieces of agent replies, which can include a name the
agent typed ("Hi Lena"). It does not store profile details such as display names or email addresses.

Atlassian asks apps that store personal data to report the account ids they hold every week, so
that closed accounts can be erased
([user privacy guide](https://developer.atlassian.com/platform/forge/user-privacy-guidelines/)).
Retract does not do this yet. Until it does, uninstalling the app erases everything it holds.

### What is never stored

- **Anything a customer wrote.** Comments by the reporter or by portal-only accounts are read,
  recognised as customer-written, and dropped. No metadata row, no words, no values (D18).
- **Full agent replies.** The body is read, indexed and discarded. Only the evidence windows above
  are kept, so an agent reviewing a match can see the context without opening every request.
- **Customer names or email addresses.** Drafts greet the customer without a name (D17); the agent
  can personalise a draft before approving it.
- **Customer text in logs.** Errors are logged by error class and route template (ids replaced with
  `:id`), never with bodies, values or names.

## Atlassian AI

When an admin turns on "Use Atlassian AI" (on by default, switchable in settings), Retract calls
the Forge LLM API, which runs on Atlassian's infrastructure. It sends:

- sentences from the knowledge base article, to pair old and new wording and to judge whether a
  changed sentence states a fact;
- the corrected fact (old and new sentence, values, article title and link), to word a draft.

It never sends customer or agent comment text to the model. Every draft, from the model or the
template, is checked against the article before anyone sees it: it must contain the new value and
the article link and no numbers or values beyond those in the corrected sentences. A model draft
that fails the check is replaced by the template. With AI off, Retract uses
its rule engine for everything and the tiers are the same; only reworded facts and draft wording
differ.

## Permissions

- Background work (ingesting pages, indexing replies) runs as the app, and only for the spaces and
  projects an admin opted in. Nothing outside them is read.
- Everything a person sees runs as that person. The global page and request panel require a
  service desk agent; requests from projects the person is not an agent on are filtered out. Page
  text and history are hidden when the person cannot view the article.
- Only someone who can edit an article can classify its changes. Only a Jira admin can change
  settings, start a backfill or export the audit log.
- Corrections are posted as the approving agent, from their click, never by a background job and
  never by Rovo or an MCP client. Rovo can stage a draft; a person sends it (D15).

## Retention

A daily job deletes indexed replies older than the retention period, removes their words, values
and links, clears quoted evidence from settled exposures over the same age, and recomputes the
ranking statistics. Admins set the period between 30 and 1,095 days.

## Deletion

Uninstalling the app deletes its Forge SQL database and key-value store for the site. Comments that
Retract posted were written by agents into JSM and stay there, as any agent reply would.

## Contact

Questions or requests about data: open an issue at
https://github.com/rahulgunwanistudy-2005/Retract/issues.
