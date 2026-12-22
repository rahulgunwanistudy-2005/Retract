/** Demo data for UI tests and the local preview: one correction with exposures in every tier and state. */
const day = 86_400_000;
const t0 = Date.parse('2026-09-01T09:00:00Z');
const iso = (d: number) => new Date(t0 + d * day).toISOString();
const versions = [1, 2, 3, 4, 5, 6].map((n, i) => ({ number: n, createdAt: iso([-60, -40, -20, 0, 18, 41][i]!), authorId: 'u', minorEdit: false }));
const summary = {
  id: 'r1', state: 'ready', counts: { exact: 3, probable: 4, possible: 3, sent: 1, candidates: 40 },
  page: { id: '101', title: 'Refund policy', url: 'https://x/wiki/101' }, subject: 'Refund window', attribute: 'duration',
  oldValue: 'within 60 days', newValue: 'within 30 days', wrongSinceVersion: 4, wrongSinceAt: iso(0), correctedAt: iso(41), createdAt: iso(41),
};
const tiers = ['exact', 'exact', 'exact', 'probable', 'probable', 'probable', 'probable', 'possible', 'possible', 'possible'] as const;
const exposures = tiers.map((tier, i) => ({
  id: 'e' + i, issueKey: 'HELP-' + (120 + i * 7), toldAt: iso(2 + i * 3.7), tier, score: 0.9 - i * 0.05, reasons: [], isPublic: i !== 4, linksPage: tier === 'exact',
  evidence: [{ text: tier === 'possible' ? 'You can ask for a refund on annual plans, the window is in our policy article.' : 'Thanks for waiting. Refunds are available within 60 days of purchase, so you are still eligible.', offset: 0 }],
  state: i === 0 ? 'sent' : i === 1 ? 'approved' : tier === 'possible' ? 'held' : 'drafted',
  draft: tier === 'possible' ? null : 'Hi, a correction to our earlier reply: refunds are available within 30 days of purchase, not 60. The current policy is here: https://x/wiki/101',
  draftSource: 'template', decidedBy: null, decidedAt: null, dismissReason: null, sentCommentId: i === 0 ? '9001' : null, error: null,
}));
export const data: Record<string, unknown> = {
  overview: { isAdmin: true, configured: true, index: { comments: 18342, lastIndexedAt: iso(42) }, backfill: null,
    retractions: [summary, { ...summary, id: 'r2', state: 'scanning', page: { id: '102', title: 'Shipping times', url: null }, subject: 'Express delivery', oldValue: '2 business days', newValue: '3 business days', counts: { exact: 0, probable: 0, possible: 0, sent: 0, candidates: 0 } }] },
  retraction: { retraction: summary, claim: { oldSentence: 'Customers can request a refund within 60 days of purchase.', newSentence: 'Customers can request a refund within 30 days of purchase.', fromVersion: 5, toVersion: 6, classifiedBy: 'u', classifiedAt: iso(41) }, pageVisible: true, versions, exposures },
};
data.issueExposures = exposures.slice(1, 2).map((e) => ({ ...e, retraction: summary }));
data.pageClaims = { monitored: true, reading: false, canEdit: true, claims: [
  { id: 'c1', status: 'pending', fromVersion: 5, toVersion: 6, subject: 'Refund window', attribute: 'duration', oldSentence: 'Customers can request a refund within 60 days of purchase.', newSentence: 'Customers can request a refund within 30 days of purchase.', oldValue: 'within 60 days', newValue: 'within 30 days', suggestion: 'correction', suggestionReason: 'the edit note says fixed typo in refund window', suggestionSignals: [], wrongSince: { version: 4, at: iso(0) }, extractor: 'rule', classifiedBy: null, retractionId: null },
  { id: 'c2', status: 'change', fromVersion: 5, toVersion: 6, subject: 'Support hours', attribute: 'time', oldSentence: 'Phone support runs 9am to 5pm.', newSentence: 'Phone support runs 8am to 6pm.', oldValue: '9am to 5pm', newValue: '8am to 6pm', suggestion: 'change', suggestionReason: null, suggestionSignals: [], wrongSince: null, extractor: 'rule', classifiedBy: 'u', retractionId: null }] };
data.getSettings = { settings: { spaceIds: ['9'], projectKeys: ['HELP'], thresholds: { theta1: 0.5, theta2: 0.3, k: 3 }, retentionDays: 365, llmEnabled: true, tone: 'neutral', tierVocabulary: [], dollarCurrency: 'USD', dateOrder: 'MDY', replyVisibility: 'public' },
  options: { projects: [{ key: 'HELP', name: 'Help desk' }, { key: 'BILL', name: 'Billing' }], spaces: [{ id: '9', key: 'KB', name: 'Knowledge base' }] } };
