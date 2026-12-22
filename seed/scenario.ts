/**
 * The demo scenario. One definition drives both the live seeder (which posts it to a site
 * through public APIs, in real time order) and the offline eval (which replays it in memory).
 *
 * Labels say what a correct matcher should report for each comment. They are eval data only:
 * production code never imports this file.
 */

export type Tier = 'exact' | 'probable' | 'possible';

/** The two corrections the eval scores: Refunds 30 -> 14 days, Plan limits Standard 5 -> 10 users. */
export interface Labels {
  refunds: Tier | null;
  planUsers: Tier | null;
}

export type Phase =
  /** After all articles exist, before Refunds v2 (the mistake). */
  | 'before'
  /** After Refunds v2 went live. */
  | 'wrong';

export interface SeedComment {
  id: string;
  phase: Phase;
  author: 'agent' | 'customer';
  public: boolean;
  /**
   * Body template. Placeholders: {refunds.url} {refunds.tiny} {refunds.help} {refunds.card}
   * {plans.url} {plans.card} {name}. `.card` renders as a smart link (inlineCard); `.url` and
   * `.help` as a link-marked URL; `.tiny` as a short link.
   */
  body: string;
  labels: Labels;
  /** Why the label is what it is (shown in the eval report). */
  note: string;
}

export interface SeedArticle {
  key: 'refunds' | 'plans' | 'sso' | 'retention' | 'hours' | 'password';
  title: string;
  /** Storage-format bodies, in version order. The final correction is left to the judge. */
  versions: string[];
}

const REFUND_BODY = (days: string): string => `
<h2>Refund window</h2>
<p>Customers can request a full refund within ${days} of purchase.</p>
<ac:structured-macro ac:name="info"><ac:rich-text-body><p>Refunds go back to the original payment method within 5-10 business days.</p></ac:rich-text-body></ac:structured-macro>
<h2>How to request a refund</h2>
<ol><li><p>Open <strong>Billing</strong> in your account.</p></li><li><p>Select the invoice you want refunded.</p></li><li><p>Choose <strong>Request refund</strong> and give a reason.</p></li></ol>
<h2>Exceptions</h2>
<ul><li><p>Add-ons bought separately are not refundable.</p></li><li><p>Refunds are not available for accounts closed for abuse.</p></li></ul>`;

const PLANS_BODY = (standardUsers: string): string => `
<h2>Limits by plan</h2>
<table><tbody>
<tr><th><p>Plan</p></th><th><p>Users</p></th><th><p>Projects</p></th><th><p>Storage</p></th></tr>
<tr><td><p>Free</p></td><td><p>3</p></td><td><p>5</p></td><td><p>2 GB</p></td></tr>
<tr><td><p>Standard</p></td><td><p>${standardUsers}</p></td><td><p>50</p></td><td><p>250 GB</p></td></tr>
<tr><td><p>Premium</p></td><td><p>100</p></td><td><p>Unlimited</p></td><td><p>1 TB</p></td></tr>
</tbody></table>
<p>Need more? Upgrade from <strong>Billing</strong> at any time; the new limits apply immediately.</p>`;

const HOURS_BODY = (hours: string, days: string): string => `
<h2>When we are available</h2>
<p>Our support team answers requests ${hours} ET, ${days}.</p>
<p>Priority 1 incidents are handled 24/7 for Premium customers.</p>`;

export const ARTICLES: SeedArticle[] = [
  { key: 'refunds', title: 'Refunds', versions: [REFUND_BODY('14 days'), REFUND_BODY('30 days')] },
  { key: 'plans', title: 'Plan limits', versions: [PLANS_BODY('5')] },
  {
    key: 'sso',
    title: 'SSO availability',
    versions: [`<h2>Single sign-on</h2><p>SAML single sign-on is available on the Premium plan and above.</p><ol><li><p>Open <strong>Security</strong> settings.</p></li><li><p>Upload your identity provider metadata.</p></li></ol>`],
  },
  {
    key: 'retention',
    title: 'Data retention',
    versions: [`<h2>How long we keep data</h2><p>Deleted projects are kept for 30 days before permanent removal.</p><table><tbody><tr><th><p>Data</p></th><th><p>Retention</p></th></tr><tr><td><p>Audit logs</p></td><td><p>12 months</p></td></tr><tr><td><p>Backups</p></td><td><p>90 days</p></td></tr></tbody></table>`],
  },
  // Support hours gets a genuine policy change (not a correction) during seeding.
  { key: 'hours', title: 'Support hours', versions: [HOURS_BODY('9am-5pm', 'Monday to Friday'), HOURS_BODY('8am-8pm', 'Monday to Saturday')] },
  {
    key: 'password',
    title: 'Password reset',
    versions: [`<h2>Reset your password</h2><ol><li><p>Select <strong>Forgot password</strong> on the sign-in page.</p></li><li><p>Enter your email address.</p></li><li><p>Use the link within 24 hours; it expires after that.</p></li></ol>`],
  },
];

const L = (refunds: Tier | null, planUsers: Tier | null = null): Labels => ({ refunds, planUsers });

export const COMMENTS: SeedComment[] = [
  // ---- Before the mistake: correct answers (14 days). Outside the wrong window.
  { id: 'b1', phase: 'before', author: 'agent', public: true, body: 'Hi {name}, you can request a full refund within 14 days of purchase. Details: {refunds.url}', labels: L(null), note: 'before the wrong version' },
  { id: 'b2', phase: 'before', author: 'agent', public: true, body: 'Refunds are available for 14 days after you buy.', labels: L(null), note: 'before the wrong version' },
  { id: 'b3', phase: 'before', author: 'agent', public: true, body: 'Our refund window is two weeks, so you are still inside it.', labels: L(null), note: 'before the wrong version' },
  { id: 'b4', phase: 'before', author: 'agent', public: true, body: 'See {refunds.card} - you have 14 days.', labels: L(null), note: 'before the wrong version' },
  { id: 'b5', phase: 'before', author: 'agent', public: true, body: 'Fourteen days is the limit for refunds, sorry this one is outside it.', labels: L(null), note: 'before the wrong version' },
  { id: 'b6', phase: 'before', author: 'agent', public: true, body: 'You can get your refund as long as it is within 14 days.', labels: L(null), note: 'before the wrong version' },
  { id: 'b7', phase: 'before', author: 'agent', public: true, body: 'Refund requests are accepted for 14 days: {refunds.tiny}', labels: L(null), note: 'before the wrong version' },
  { id: 'b8', phase: 'before', author: 'agent', public: true, body: 'Happy to help with the refund, the policy gives 14 days from purchase.', labels: L(null), note: 'before the wrong version' },

  // ---- Wrong window: 37 comments.
  // Exact: link the Refunds article.
  { id: 'e1', phase: 'wrong', author: 'agent', public: true, body: 'Hi {name}, refunds are available within 30 days of purchase. Here is the policy: {refunds.url}', labels: L('exact'), note: 'link + old value' },
  { id: 'e2', phase: 'wrong', author: 'agent', public: true, body: 'You are still inside the refund window. Our refund article explains the steps: {refunds.card}', labels: L('exact'), note: 'smart link only' },
  { id: 'e3', phase: 'wrong', author: 'agent', public: true, body: 'Sure, see {refunds.tiny} for how refunds work.', labels: L('exact'), note: 'tiny link' },
  { id: 'e4', phase: 'wrong', author: 'agent', public: true, body: 'Here is the article on this: {refunds.help}', labels: L('exact'), note: 'help-center link' },
  { id: 'e5', phase: 'wrong', author: 'agent', public: true, body: 'Since you bought it last week you qualify. Our policy allows 30 days: {refunds.url}', labels: L('exact'), note: 'link + old value' },
  { id: 'e6', phase: 'wrong', author: 'agent', public: true, body: 'I have attached our refunds guide {refunds.card} - you have a month to request it.', labels: L('exact'), note: 'link; paraphrased value' },
  { id: 'e7', phase: 'wrong', author: 'agent', public: true, body: 'Please follow the steps in {refunds.url} and the billing team will process it.', labels: L('exact'), note: 'link only' },
  { id: 'e8', phase: 'wrong', author: 'agent', public: true, body: 'Thirty days is the window for annual and monthly plans, see {refunds.tiny}.', labels: L('exact'), note: 'tiny link + value in words' },
  { id: 'e9', phase: 'wrong', author: 'agent', public: true, body: 'Linking the refund policy for reference: {refunds.help}', labels: L('exact'), note: 'help-center link' },
  { id: 'e10', phase: 'wrong', author: 'agent', public: true, body: 'Absolutely. The full process is documented here {refunds.card}. Refunds go back to the original card.', labels: L('exact'), note: 'smart link' },
  // Probable: quote the wrong value in refund context, no link.
  { id: 'p1', phase: 'wrong', author: 'agent', public: true, body: 'You can get a full refund within 30 days of purchase, so you are covered.', labels: L('probable'), note: 'value next to subject' },
  { id: 'p2', phase: 'wrong', author: 'agent', public: true, body: 'Good news: our refund window is 30 days, and you bought the plan 12 days ago.', labels: L('probable'), note: 'value next to subject' },
  { id: 'p3', phase: 'wrong', author: 'agent', public: true, body: 'Refunds can be requested up to 30 days after purchase.', labels: L('probable'), note: 'qualified value' },
  { id: 'p4', phase: 'wrong', author: 'agent', public: true, body: 'As long as it is within thirty days of the purchase date we can refund you.', labels: L('probable'), note: 'value in words' },
  { id: 'p5', phase: 'wrong', author: 'agent', public: true, body: 'We offer refunds for 30 days on all plans.', labels: L('probable'), note: 'value next to subject' },
  { id: 'p6', phase: 'wrong', author: 'agent', public: true, body: 'Yes, you are eligible for a refund - the limit is 30 days from the invoice date.', labels: L('probable'), note: 'value a few words from subject' },
  { id: 'p7', phase: 'wrong', author: 'agent', public: true, body: 'The 30-day refund period applies to annual subscriptions as well.', labels: L('probable'), note: 'hyphenated value' },
  { id: 'p8', phase: 'wrong', author: 'agent', public: true, body: 'Refund requests are accepted for 30 days. I have started yours now.', labels: L('probable'), note: 'value next to subject' },
  { id: 'p9', phase: 'wrong', author: 'agent', public: true, body: 'If you change your mind, refunds are possible within 30 days.', labels: L('probable'), note: 'value next to subject' },
  { id: 'p10', phase: 'wrong', author: 'agent', public: true, body: 'You have 30 days to ask for your money back.', labels: L('probable'), note: 'no "refund" word: a known hard case' },
  { id: 'p11', phase: 'wrong', author: 'agent', public: true, body: 'Our refund policy gives you 30 days. I will process it today.', labels: L('probable'), note: 'value next to subject' },
  { id: 'p12', phase: 'wrong', author: 'agent', public: true, body: '30 days is our refund window, so there is still time.', labels: L('probable'), note: 'value before subject' },
  // Customer-authored text never counts as told.
  { id: 'c1', phase: 'wrong', author: 'customer', public: true, body: 'Your website says I can get a refund within 30 days, so I would like one.', labels: L(null), note: 'customer said it' },
  { id: 'c2', phase: 'wrong', author: 'customer', public: true, body: 'My colleague said refunds take 30 days?', labels: L(null), note: 'customer said it' },
  { id: 'c3', phase: 'wrong', author: 'customer', public: true, body: 'I was told 30 days for refunds, is that right? {refunds.url}', labels: L(null), note: 'customer said it, with link' },
  { id: 'c4', phase: 'wrong', author: 'customer', public: true, body: 'Refund please, it has been less than 30 days.', labels: L(null), note: 'customer said it' },
  // Possible: refund talk with no value or link evidence. Held.
  { id: 'q1', phase: 'wrong', author: 'agent', public: true, body: 'I have passed your refund request to the billing team, they will confirm whether the refund can go ahead.', labels: L('possible'), note: 'subject only' },
  { id: 'q2', phase: 'wrong', author: 'agent', public: true, body: 'Refunds are handled under our refund policy; you should be fine given your purchase date.', labels: L('possible'), note: 'subject only' },
  { id: 'q3', phase: 'wrong', author: 'agent', public: true, body: 'You are eligible for a refund under the standard refund terms.', labels: L('possible'), note: 'subject only' },
  { id: 'q4', phase: 'wrong', author: 'agent', public: true, body: 'Let me check the refund rules for your plan and come back to you about the refund.', labels: L('possible'), note: 'subject only' },
  // Already gave the right answer.
  { id: 'a1', phase: 'wrong', author: 'agent', public: true, body: 'Refunds are available within 14 days of purchase, not 30 days.', labels: L(null), note: 'already says 14 days' },
  { id: 'a2', phase: 'wrong', author: 'agent', public: true, body: 'Our refund window is 14 days. {refunds.url}', labels: L(null), note: 'already says 14 days, with link' },
  { id: 'a3', phase: 'wrong', author: 'agent', public: true, body: 'You have 14 days to request a refund.', labels: L(null), note: 'already says 14 days' },
  // Same value, different subject.
  { id: 'n1', phase: 'wrong', author: 'agent', public: true, body: 'Your free trial lasts 30 days, after that billing starts.', labels: L(null), note: '30-day trial' },
  { id: 'n2', phase: 'wrong', author: 'agent', public: true, body: 'We aim to resolve priority 2 tickets within 30 days under our SLA.', labels: L(null), note: '30-day SLA' },
  { id: 'n3', phase: 'wrong', author: 'agent', public: true, body: 'The 30-day trial includes all Premium features.', labels: L(null), note: '30-day trial' },
  { id: 'n4', phase: 'wrong', author: 'agent', public: true, body: 'Invoices are due within 30 days of issue.', labels: L(null), note: 'net 30 invoices' },

  // ---- Other traffic in the same period.
  { id: 'i1', phase: 'wrong', author: 'agent', public: false, body: 'Internal: customer quoted the 30 day refund policy, approved.', labels: L(null), note: 'internal note' },
  { id: 'h1', phase: 'before', author: 'agent', public: true, body: 'Our support team answers requests 9am-5pm ET, Monday to Friday.', labels: L(null), note: 'support hours' },
  { id: 'h2', phase: 'wrong', author: 'agent', public: true, body: 'We are back on Monday at 9am, our hours are Monday to Friday.', labels: L(null), note: 'support hours' },
  { id: 'h3', phase: 'wrong', author: 'agent', public: true, body: 'Priority 1 incidents are handled 24/7 on Premium.', labels: L(null), note: 'support hours' },
  { id: 'r1', phase: 'wrong', author: 'agent', public: true, body: 'Deleted projects stay recoverable for 30 days, then they are removed.', labels: L(null), note: '30 days, retention subject' },
  { id: 'r2', phase: 'wrong', author: 'agent', public: true, body: 'Your reset link is valid for 24 hours.', labels: L(null), note: 'password reset' },

  // ---- Plan limits (the judge's "try your own edit": Standard 5 -> 10 users).
  { id: 'u1', phase: 'before', author: 'agent', public: true, body: 'Standard covers up to 5 users. Details: {plans.url}', labels: L(null, 'exact'), note: 'link + old value' },
  { id: 'u2', phase: 'before', author: 'agent', public: true, body: 'On the Standard plan you can add 5 users.', labels: L(null, 'probable'), note: 'value next to subject' },
  { id: 'u3', phase: 'wrong', author: 'agent', public: true, body: 'Standard includes up to five users, so you would need Premium for more.', labels: L(null, 'probable'), note: 'value in words' },
  { id: 'u4', phase: 'wrong', author: 'agent', public: true, body: 'You can have 5 users on Standard.', labels: L(null, 'probable'), note: 'value before subject' },
  { id: 'u5', phase: 'wrong', author: 'customer', public: true, body: 'We need more than 5 users on Standard.', labels: L(null), note: 'customer said it' },
  { id: 'u6', phase: 'wrong', author: 'agent', public: true, body: 'The Free plan includes 5 projects.', labels: L(null), note: 'same number, different unit' },
  { id: 'u7', phase: 'wrong', author: 'agent', public: true, body: 'I have reset passwords for 5 users on your account today.', labels: L(null), note: 'same value, different subject' },
  { id: 'u8', phase: 'wrong', author: 'agent', public: true, body: 'The Standard plan user limits are in our plan limits article; tell me if you need more seats on Standard.', labels: L(null, 'possible'), note: 'subject only' },
];

/** Demo customers, invented for the scenario. Replies greet them by first name. */
export const CUSTOMERS = ['Sam Whitlock', 'Priya Nair', 'Alex Moreno', 'Jordan Ellis', 'Mei Tanaka', 'Tomas Lindqvist', 'Ana Ferreira', 'Kofi Asante', 'Lena Vogt', 'Ravi Menon'];
export const NAMES = CUSTOMERS.map((c) => c.split(' ')[0]!);

// ---------------------------------------------------------------------------------------------
// Rendering to ADF for the live seeder and the offline eval, so both see identical bodies.

export interface ArticleUrls {
  url: string;
  tiny: string;
  help: string;
}

export interface RenderContext {
  refunds: ArticleUrls;
  plans: ArticleUrls;
  name: string;
}

export interface AdfLike {
  type: string;
  attrs?: Record<string, unknown>;
  content?: AdfLike[];
  text?: string;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

export function renderComment(body: string, ctx: RenderContext): AdfLike {
  const inline: AdfLike[] = [];
  const re = /\{(refunds|plans)\.(url|tiny|help|card)\}|\{name\}/g;
  let last = 0;
  for (let m = re.exec(body); m; m = re.exec(body)) {
    if (m.index > last) inline.push({ type: 'text', text: body.slice(last, m.index) });
    if (m[0] === '{name}') inline.push({ type: 'text', text: ctx.name });
    else {
      const urls = ctx[m[1] as 'refunds' | 'plans'];
      const kind = m[2] as 'url' | 'tiny' | 'help' | 'card';
      if (kind === 'card') inline.push({ type: 'inlineCard', attrs: { url: urls.url } });
      else {
        const href = urls[kind];
        inline.push({ type: 'text', text: href, marks: [{ type: 'link', attrs: { href } }] });
      }
    }
    last = m.index + m[0].length;
  }
  if (last < body.length) inline.push({ type: 'text', text: body.slice(last) });
  return { type: 'doc', content: [{ type: 'paragraph', content: inline }] };
}
