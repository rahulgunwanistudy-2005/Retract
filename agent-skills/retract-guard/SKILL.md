---
name: retract-guard
description: Use when drafting or reviewing a customer support reply for an Atlassian service desk that has the Retract app installed. Checks the reply against corrected knowledge base facts through the Retract MCP server and looks up whether a customer was told an outdated fact.
---

# Retract guard (MCP clients)

This skill is for agents outside Atlassian (for example Claude Code or another MCP client) connected to the Retract MCP server at `https://mcp.atlassian.com/forge/<app id>`. A site admin must first allow external access for Retract under Atlassian Administration > Apps > Sites > your site > Connected apps. Tools run with your Atlassian permissions.

## Before sending a reply that states a fact

1. Call the `check-claim` tool with the complete reply text.
2. If it returns warnings, replace each outdated phrase with the current value it returns and keep the article link. Change nothing else.
3. If it returns no warnings, the reply matches every active correction.

## When asked about a request

1. Call `get-exposures` with the request key.
2. Report what the customer was told, when, the corrected value, and whether a correction has been sent.

## When asked to rewrite a correction

1. Write the new text; include the article link exactly as returned.
2. Call `stage-correction` only after the person agrees. It stages a draft; an agent still approves and sends it in Jira.

Never invent values, dates, counts or links that a tool did not return.
