# Copy

Plain verbs, sentence case, no emoji, no exclamation marks, no "AI-powered". Name things the way
a support team does.

## Vocabulary (use these words everywhere, the same way)

| Thing | Word in the UI |
|---|---|
| A confirmed fix to a wrong fact | correction |
| The set of customers told the wrong fact for one correction | affected requests |
| One affected request | request |
| Exact / Probable / Possible | Exact match / Likely match / Possible match |
| Time the article was wrong | wrong window |
| The reply we prepare | draft |
| Editor decision | It was wrong / The policy changed / Not a fact |

## Buttons and their results

| Button | Result message |
|---|---|
| Approve | Approved. Ready to send. |
| Send | Sent to the customer. |
| Send approved (n) | Sent n corrections. |
| Dismiss | Dismissed. |
| Save draft | Draft saved. |
| It was wrong | Correction started. Finding affected requests. |
| The policy changed | Marked as a policy change. Nothing to correct. |
| Not a fact | Ignored. |
| Save settings | Settings saved. |
| Start backfill | Backfill started. |

## Empty and error states

- No corrections yet: "No corrections yet. When an editor marks a knowledge base fix as 'It was wrong', the affected requests show up here."
- Not configured: "Choose the knowledge base spaces and service projects to watch in Retract settings."
- Panel, nothing found: "No outdated facts were found on this request."
- Byline, nothing to review: "No fact changes on this page yet."
- Byline, version not compared yet: "Reading the latest version for changed facts."
- Not configured, for an agent: "Retract is not set up yet. Ask a Jira admin to choose the spaces and projects to watch."
- Forbidden: "You need to be a {need} to do this."
- Failed: "That did not work. Try again; if it keeps failing, check the app's logs."
- Send failed: "Not sent ({error}). The draft is kept; approve it again to retry."
