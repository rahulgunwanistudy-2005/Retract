# Design

Retract lives inside Jira and Confluence, so it uses Atlaskit components and Atlassian design
tokens only: it matches the host, and light and dark themes come from `view.theme.enable()`.
With colour and type set by the platform, the one distinctive element is the Wrong Window ribbon.
Everything around it stays quiet.

## Who and what

- **Service desk agents** review the requests where they (or a colleague) repeated a fact the
  knowledge base has since corrected, and approve a correction for each.
- **KB editors** say whether an edit fixed a mistake or changed a policy. Only fixes start a
  retraction.
- **Jira admins** choose which spaces and projects Retract watches.

## Tokens in use

| Role | Token |
|---|---|
| Page and panels | `elevation.surface`, `elevation.surface.raised`, `color.border` |
| Text | `color.text`, `color.text.subtle`, `color.text.subtlest` |
| Wrong window band | `color.background.danger` fill, `color.border.danger` hatching |
| Exact | `color.icon.danger` |
| Probable | `color.icon.warning` |
| Possible | `color.icon.discovery` |
| Sent | `color.icon.success` |
| Focus | `color.border.focused` (Atlaskit default) |

No other colours. Tier colours are always paired with the tier's name, never colour alone.

## The Wrong Window ribbon

A horizontal time axis from the first version shown to the correction:

```
 v1          v2 ////////////////////////////// v3
 |           |  | |  ||   |     |  |     |   |
             wrong since 3 Nov             corrected 21 Nov
```

- Version marks sit on the axis, labelled with their number; the version that introduced the
  wrong fact and the correcting version are emphasised.
- The wrong window is a hatched danger band.
- Each exposure is a tick inside the band at the time the customer was told. Tick height and
  colour encode the tier (Exact tallest). A tick is a button: it scrolls to that exposure.
- Below the axis, one sentence states the window and the count in words, so the ribbon is never
  the only carrier of the information (screen readers get the sentence and a list).

## Surfaces

1. **Jira global page.** Left: corrections, newest first, each showing the article title, the
   old value struck through, the new value, and the open count. Right: detail. The old value
   (struck) and new value at heading size, then the ribbon, then exposures grouped by tier,
   then the action bar (approve selected, send approved).
2. **Request panel (JSM).** For one request: what this customer was told, when, the corrected
   value, the draft, and Approve / Send / Dismiss.
3. **Confluence byline.** For the editor: each fact this edit changed, the suggestion (fix or
   policy change) with its reason, and three buttons: It was wrong / The policy changed / Not a fact.
4. **Settings (Jira admin).** Spaces to watch, projects to index, reply visibility, tone,
   retention, AI drafting on or off, index status with a Backfill button, audit export.

## Rules

- One bold element per screen (the ribbon, or on the byline the struck old value). No stat tiles.
- Left-aligned, single reading column inside each pane, line length under 80 characters.
- Motion only on user action (expand evidence, send progress). Respects reduced motion.
- Keyboard: every action reachable; ribbon ticks are focusable buttons with labels.
