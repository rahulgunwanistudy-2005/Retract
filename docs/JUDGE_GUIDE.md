# Judge guide

Two ways to try it. The **quick path** takes about 5 minutes, needs no terminal, and uses your own
article and request. The **full scenario** takes about 15 minutes and loads six articles and about
50 requests, which is where the timeline and the match tiers show their worth.

## Quick path: your own data, no terminal

1. Install the app for Jira and Confluence (step 1 below).
2. In Jira, open **Apps > Retract** and select **Open settings**. Choose one Confluence space and
   one service project, then **Save settings**.
3. In that space, publish a page called **Refunds** with the sentence: *Customers can request a
   full refund within 30 days of purchase.*
4. On any request in that project, reply to the customer: *You can get a full refund within 30 days
   of purchase.*
5. Edit the page: change 30 to 14 and publish. Open the **Retract** byline item and select **It was
   wrong**.
6. Back in **Apps > Retract**, the request is listed with the words that were used and a drafted
   correction. Edit it, **Approve**, then **Send approved**.

Any fact works: a price, a limit, a date, a plan name. Nothing in the app knows about refunds.

## What you need

- An Atlassian Cloud site with Jira Service Management and Confluence, where you are a Jira admin,
  a service desk agent and can create pages in one Confluence space. Rovo is needed only for the
  agent and MCP steps.
- For the full scenario only: Node 24 and this repository, to load the demo data with your own API
  token.

## 1. Install

Open the installation link from the submission, choose your site, and install for **Jira**. Then
open the link again and install for **Confluence** on the same site. Retract asks only for read
access to Jira work, read and write access to service requests (to post the corrections you
approve), and read access to Confluence pages and spaces.

## 2. Load the demo data

The seeder uses your account and the public REST APIs. It creates a **Help Center** space (HELPKB),
a **Customer Support** service project (HELP) and ten demo customers at example.com, then posts six
articles and about 50 requests in order. It does not touch existing spaces or projects.

```bash
npm install
```

```bash
export ATLASSIAN_SITE=https://<your-site>.atlassian.net ATLASSIAN_EMAIL=<your login email>
```

```bash
npm run seed
```

It asks for an API token with hidden input. Create one at id.atlassian.com under Security, API
tokens, with the plain **Create API token** button (a token with scopes does not work here).

Requests are raised on behalf of the demo customers so their words stay theirs; your account posts
the agent replies. If the run is interrupted, start it again and it resumes. To use a space or
service project you already have, see the comment at the top of `scripts/seed-site.ts`.

During seeding the Refunds article changes from "14 days" to "30 days". That is the mistake: from
here on, agents quote 30 days to customers.

## 3. Point Retract at the data

In Jira, open **Apps > Retract** and select **Open settings**. Later, the same page is under Jira's
app management, as **Configure** for Retract.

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

- Open an affected request, choose **Ask Rovo**, switch to **Retract Desk** and ask "Was the customer
  on this request told anything outdated?" It names the article, the old and new value, and the state
  of the correction.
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
| Seeder stops with 400 on a project or space | The key HELP or HELPKB is already in use; choose others with `SEED_NEW_SPACE` and `SEED_NEW_PROJECT` (top of `scripts/seed-site.ts`) |
| Seeder stops with 400 on a request | Only with your own desk: the request type must need nothing beyond Summary and Description |
| Seeder stops with 400 on a page | A page with the same title exists in the space; rename it or use another space |
