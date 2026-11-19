---
name: retract-guard
description: Check support replies against corrected knowledge base facts before they reach a customer, and look up whether a customer on a request was told something the knowledge base has since corrected.
allowed-tools: check-claim get-exposures
---

# Retract guard

Use this skill whenever a support reply quotes a policy, limit, price, date, plan, contact detail or procedure, and before such a reply is sent.

## Check a reply

1. Call `check-claim` with the complete reply text, not a summary.
2. If `ok` is true, say that the reply matches every active correction and give `checkedCorrections`.
3. If there are `warnings`, for each one:
   - quote the outdated phrase (`outdated`),
   - give the current value (`current`) and the article (`pageTitle`, `pageUrl`),
   - propose a corrected sentence that changes only that fact.
4. Do not change other facts in the reply. Do not add numbers, dates or links that the tool did not return.

## Look up a request

1. Call `get-exposures` with the request key (for example `SUP-123`).
2. For each item, report the tier (exact, probable, possible), when the customer was told, the article and the old and new values, and the state of the correction (`drafted`, `approved`, `sent`, `dismissed`, `held`).
3. A `held` item is a possible match with no draft: say a person needs to decide whether it applies.

## Limits

- These tools never send anything to a customer. An agent approves and sends corrections in Retract.
- If a tool returns an error about permissions, report it and stop.
