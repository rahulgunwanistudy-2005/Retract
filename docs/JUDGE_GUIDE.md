# Judge guide

About 15 minutes from install to sending a correction. Status: written against the code and the
simulated site in `test/seed.test.ts`; it gets its first live run once the app is deployed to a dev
site (see STATUS.md).

## What you need

- An Atlassian Cloud site with Jira Service Management and Confluence, where you are a Jira admin,
  a service desk agent and can create pages in one Confluence space. Rovo is needed only for the
  agent and MCP steps.
- Node 24 and this repository, to load the demo data with your own API token.

## 1. Install

Open the installation link from the submission, choose your site, and install for **Jira**. Then
open the link again and install for **Confluence** on the same site. Retract asks only for read
access to Jira work, read and write access to service requests (to post the corrections you
approve), and read access to Confluence pages and spaces.

## 2. Load the demo data

The seeder creates six knowledge base articles and about 50 support requests on your site, in the
same order as the offline evaluation, using your account through the public REST APIs.

```bash
npm install
```

```bash
export ATLASSIAN_SITE=https://<your-site>.atlassian.net
export ATLASSIAN_EMAIL=<your login email>
export ATLASSIAN_API_TOKEN=<an API token from id.atlassian.com, Security, API tokens>
export SEED_SPACE_KEY=<an existing space key>
export SEED_SERVICE_DESK_ID=<service desk id>
export SEED_REQUEST_TYPE_ID=<a request type with Summary and Description>
export SEED_CUSTOMER_EMAIL='<you>+retract-{n}@<your domain>'
```

```bash
npm run seed
```

Requests are raised on behalf of the customer addresses so their words stay theirs; your account
posts the agent replies. The run takes a few minutes and resumes if interrupted.

During seeding the Refunds article changes from "14 days" to "30 days". That is the mistake: from
here on, agents quote 30 days to customers.

## 3. Point Retract at the data

In Jira, open Retract's settings (the **Configure** link for Retract in Jira's app management).

1. Under **Knowledge base spaces**, choose the space you seeded.
2. Under **Service projects**, choose the service project you seeded.
3. Select **Save settings**, then **Index past replies**. The status line shows progress.

## 4. Correct the article

Open the **Refunds** article in Confluence and change "30 days" back to "14 days". Publish.

Open the article's **Retract** byline item. It lists the changed fact with a suggestion. Select
**It was wrong**. This is the only step that starts a search for affected customers. Choosing
**The policy changed** records the change and does nothing else.

The seeder also changed **Support hours**, which is a real policy change: the old hours were true
at the time. Mark it **The policy changed** and nobody is contacted.

## 5. Review and send

Open **Apps > Retract** in Jira.

- The **Wrong Window** ribbon shows the article's versions, the hatched span when it said 30 days,
  and a tick for every affected reply at the moment the customer was told. Select a tick to jump
  to that request.
- Matches are grouped as **Exact** (linked the article and stated 30 days), **Likely** (stated 30
  days about refunds) and **Possible** (talked about refunds without a value; decide yourself).
  Each shows the words the agent used, with the old value highlighted.
- Edit a draft if you like, then **Approve**. **Send approved** posts each correction as you, once.
  Sending again, refreshing or double-clicking does not post twice.
- **Dismiss** asks for a reason. Every decision is in the audit log (settings, **Download audit
  log**).

Open any affected request in the agent view: the **Retract corrections** panel shows the same correction for
that customer.

## 6. Rovo and MCP

With Rovo on your site:

- Chat with **Retract Desk**: "Is it true that refunds are available for 30 days?" It answers from
  corrected facts you can see, with the article link.
- The **retract-guard** skill checks a draft reply before it is sent: paste a reply that says 30
  days and it flags it.
- External agents: an admin enables the app's MCP server under Atlassian Administration, Apps,
  Sites, your site, Connected apps. The tools are the same and run with the signed-in user's
  permissions. Rovo and MCP can stage a draft, never send it.

## What to look for

- Nothing reaches a customer without a person selecting **Send approved**.
- The tiers do not depend on the model. Turn off **Use Atlassian AI** in settings, choose **Search
  again** on the correction, and the matches stay the same; only draft wording changes.
- Permissions: an agent who is not on the service project does not see its requests; someone who
  cannot view the article sees no article text.
- `npm run eval` prints per-tier precision and recall for the same scenario, and
  `test/seed.test.ts` checks that the seeded data produces exactly those tiers.

## If something looks wrong

| Symptom | Check |
|---|---|
| Byline says the space is not watched | Step 3, then edit the article again |
| No matches after "It was wrong" | **Index past replies** finished (settings status line), then **Search again** |
| Seeder stops with 400 on a request | The request type needs Summary and Description, and the customer addresses must be allowed to raise requests |
| Seeder stops with 400 on a page | A page with the same title exists in the space; rename it or use another space |
