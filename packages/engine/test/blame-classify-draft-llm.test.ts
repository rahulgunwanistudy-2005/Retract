import { describe, expect, it } from 'vitest';
import { z } from 'zod';
import { blameClaim, type VersionSnapshot } from '../src/blame.js';
import { suggestClassification } from '../src/classify.js';
import { chooseDraft, deterministicDraft, lintDraft, type DraftFacts } from '../src/draft.js';
import { ClaimJudgement, DraftReply, Rationale, claimCacheKey, claimPrompt, draftPrompt, extractJson, llmJson, rationalePrompt, type LlmClient } from '../src/llm.js';
import { analyseEdit, retractionTarget, toBlocks } from '../src/pipeline.js';
import { blocks, doc } from './helpers/doc.js';

const refunds = (days: string): VersionSnapshot['blocks'] => blocks('# Refunds', `Customers can request a full refund within ${days} of purchase.`);

function history(...bodies: string[]): Map<number, VersionSnapshot> {
  const m = new Map<number, VersionSnapshot>();
  bodies.forEach((d, i) => m.set(i + 1, { version: i + 1, createdAt: `2026-11-${String(i + 1).padStart(2, '0')}T10:00:00Z`, authorId: `u${i + 1}`, blocks: d === 'MISSING' ? [] : refunds(d) }));
  return m;
}
const loader = (h: Map<number, VersionSnapshot>, missing: number[] = []) => async (v: number) => (missing.includes(v) ? null : h.get(v) ?? null);

const claim = { oldValueKey: 'dur:P30D', oldSentence: 'Customers can request a full refund within 30 days of purchase.', subjectTerms: [{ term: 'refund', weight: 1 }] };

describe('blameClaim', () => {
  it('finds the first version of the contiguous wrong run', async () => {
    const h = history('14 days', '30 days', '30 days', '30 days');
    const r = await blameClaim(claim, 4, loader(h));
    expect(r?.wrongSince).toMatchObject({ version: 2, authorId: 'u2', sentence: claim.oldSentence });
    expect(r?.before?.version).toBe(1);
    expect(r?.before?.valueKeys).toEqual(['dur:P14D']);
    expect(r?.reachedFirstVersion).toBe(false);
    expect(r?.confidence).toBe(1);
  });

  it('starts the window at a re-add when the value was removed in between', async () => {
    const h = history('30 days', '14 days', '30 days', '30 days');
    const r = await blameClaim(claim, 4, loader(h));
    expect(r?.wrongSince.version).toBe(3);
  });

  it('reaches version 1 when the claim was always there', async () => {
    const h = history('30 days', '30 days');
    const r = await blameClaim(claim, 2, loader(h));
    expect(r?.wrongSince.version).toBe(1);
    expect(r?.reachedFirstVersion).toBe(true);
    expect(r?.before).toBeNull();
  });

  it('skips missing versions with reduced confidence', async () => {
    const h = history('14 days', '30 days', '30 days', '30 days');
    const r = await blameClaim(claim, 4, loader(h, [3]));
    expect(r?.wrongSince.version).toBe(2);
    expect(r?.missingVersions).toEqual([3]);
    expect(r?.confidence).toBeCloseTo(0.9);
  });

  it('honours the walk limit', async () => {
    const h = history('30 days', '30 days', '30 days', '30 days', '30 days');
    const r = await blameClaim(claim, 5, loader(h), { maxVersions: 2 });
    expect(r?.wrongSince.version).toBe(4);
    expect(r?.confidence).toBeCloseTo(0.7);
  });

  it('returns null when the claim is absent from the starting version or the version is missing', async () => {
    const h = history('14 days');
    expect(await blameClaim(claim, 1, loader(h))).toBeNull();
    expect(await blameClaim(claim, 9, loader(h))).toBeNull();
  });

  it('blames negation claims by sentence similarity', async () => {
    const m = new Map<number, VersionSnapshot>([
      [1, { version: 1, createdAt: '2026-11-01T00:00:00Z', authorId: null, blocks: blocks('Add-ons are not refundable.') }],
      [2, { version: 2, createdAt: '2026-11-02T00:00:00Z', authorId: null, blocks: blocks('Add-ons are refundable.') }],
    ]);
    const r = await blameClaim({ oldValueKey: null, oldSentence: 'Add-ons are refundable.', subjectTerms: [] }, 2, async (v) => m.get(v) ?? null);
    expect(r?.wrongSince.version).toBe(2);
    expect(r?.before?.sentence).toBe('Add-ons are not refundable.');
  });
});

describe('suggestClassification', () => {
  const blame = {
    wrongSince: { version: 2, createdAt: '2026-11-02T00:00:00Z', authorId: 'u2', sentence: 's' },
    before: { version: 1, createdAt: '2026-11-01T00:00:00Z', authorId: 'u1', sentence: 's', valueKeys: ['dur:P14D'] },
    reachedFirstVersion: false,
    missingVersions: [],
    walked: 3,
    confidence: 1,
  };
  const input = { versionMessage: null, oldValueKey: 'dur:P30D', newValueKey: 'dur:P14D', newSentence: 'Refunds within 14 days.', blame, editedAt: '2026-11-17T00:00:00Z' };

  it('suggests correction for a recent revert', () => {
    const r = suggestClassification(input);
    expect(r.suggestion).toBe('correction');
    expect(r.signals).toEqual(['reverts_to_earlier_value', 'wrong_value_recent']);
    expect(r.reason).toBe('Looks like a correction: the new value is what the page said before and the old value had only been on the page for a short time.');
  });

  it('reads version messages', () => {
    expect(suggestClassification({ ...input, blame: null, versionMessage: 'Fix typo in refund window' }).suggestion).toBe('correction');
    expect(suggestClassification({ ...input, blame: null, versionMessage: 'New policy from December' }).suggestion).toBe('change');
  });

  it('spots effective dates and long-standing values', () => {
    const r = suggestClassification({
      ...input,
      newSentence: 'Effective 1 December, refunds are available within 14 days.',
      blame: { ...blame, before: null, wrongSince: { ...blame.wrongSince, createdAt: '2024-01-01T00:00:00Z' } },
    });
    expect(r.suggestion).toBe('change');
    expect(r.signals).toEqual(['new_text_says_effective_date', 'wrong_value_long_standing']);
  });

  it('is unsure without signals', () => {
    const r = suggestClassification({ ...input, blame: null });
    expect(r).toMatchObject({ suggestion: 'unsure', signals: [] });
    expect(r.reason).toMatch(/No signal/);
    const mixed = suggestClassification({ ...input, blame: { ...blame, before: null, wrongSince: { ...blame.wrongSince, createdAt: '2026-10-25T00:00:00Z' } } });
    expect(mixed.reason).toMatch(/^Mixed signals/);
  });
});

describe('drafts', () => {
  const facts: DraftFacts = {
    customerName: 'Sam',
    subject: 'refund window',
    attribute: 'Refund window',
    oldText: '30 days',
    newText: '14 days',
    oldSentence: 'Refunds within 30 days.',
    newSentence: 'Refunds within 14 days.',
    pageTitle: 'Refunds',
    pageUrl: 'https://acme.atlassian.net/wiki/spaces/KB/pages/1001',
    tone: 'neutral',
  };
  const lint = { newValueKey: 'dur:P14D', oldValueKey: 'dur:P30D', pageUrl: facts.pageUrl };

  it('renders every tone and passes its own lint', () => {
    for (const tone of ['warm', 'neutral', 'brief'] as const) {
      const d = deterministicDraft({ ...facts, tone });
      expect(d).toContain('14 days');
      expect(lintDraft(d, lint)).toEqual({ ok: true, problems: [] });
    }
    expect(deterministicDraft({ ...facts, customerName: null })).toMatch(/^Hello,/);
  });

  it('renders negation and removal drafts', () => {
    const neg = deterministicDraft({ ...facts, oldText: null, newText: null, oldSentence: 'Add-ons are refundable.', newSentence: 'Add-ons are not refundable.' });
    expect(neg).toContain('"Add-ons are not refundable."');
    const removed = deterministicDraft({ ...facts, oldText: null, newText: null, newSentence: null });
    expect(removed).toContain('has been removed');
  });

  it('lints LLM drafts', () => {
    expect(lintDraft('', lint).problems).toEqual(['empty']);
    expect(lintDraft('Sorry, it is 14 days.', lint).problems).toEqual(['missing_link']);
    expect(lintDraft(`Sorry, see ${facts.pageUrl}`, lint).problems).toEqual(['missing_new_value']);
    expect(lintDraft(`It is 14 days, plus a $10 fee. ${facts.pageUrl}`, lint).problems).toEqual(['unexpected_value']);
    expect(lintDraft(`It is 14 days, ref 7. ${facts.pageUrl}`, lint).problems).toEqual(['unexpected_number']);
    expect(lintDraft(`${'x'.repeat(2001)} 14 days ${facts.pageUrl}`, lint).problems).toEqual(['too_long']);
    expect(lintDraft(`We said "Refunds within 14 days." ${facts.pageUrl}`, { ...lint, allowedQuotes: ['Refunds within 14 days.'] }).ok).toBe(true);
  });

  it('chooses the LLM draft only when it lints clean', () => {
    const good = `Hello Sam,\n\nWe told you 30 days earlier. The correct refund window is 14 days: ${facts.pageUrl}\n\nSorry about that.`;
    expect(chooseDraft(good, facts, lint)).toMatchObject({ source: 'llm', problems: [] });
    expect(chooseDraft(good, facts, lint).text).toContain('\n\n');
    expect(chooseDraft('It is 14 days.', facts, lint)).toMatchObject({ source: 'template', problems: ['missing_link'] });
    expect(chooseDraft(null, facts, lint).source).toBe('template');
  });
});

describe('llm contracts', () => {
  const stub = (...replies: Array<string | Error>): LlmClient & { calls: string[] } => {
    const calls: string[] = [];
    let i = 0;
    return {
      calls,
      async complete(req) {
        calls.push(req.user);
        const r = replies[Math.min(i++, replies.length - 1)]!;
        if (r instanceof Error) throw r;
        return r;
      },
    };
  };

  it('extracts JSON from fenced or chatty replies', () => {
    expect(extractJson('```json\n{"a": 1}\n```')).toEqual({ a: 1 });
    expect(extractJson('Sure! {"a": {"b": "}"}} done')).toEqual({ a: { b: '}' } });
    expect(extractJson('{"a": "say \\"hi\\""}')).toEqual({ a: 'say "hi"' });
    expect(() => extractJson('nothing')).toThrow(/no JSON/);
    expect(() => extractJson('{"a": 1')).toThrow(/unterminated/);
  });

  it('validates, retries once with the error, then gives up', async () => {
    const schema = z.object({ reason: z.string() });
    const ok = await llmJson(stub('{"reason": "x"}'), { system: 's', user: 'u' }, schema);
    expect(ok).toEqual({ ok: true, value: { reason: 'x' }, attempts: 1 });

    const s2 = stub('{"wrong": 1}', '{"reason": "y"}');
    const retried = await llmJson(s2, { system: 's', user: 'u' }, schema);
    expect(retried).toMatchObject({ ok: true, attempts: 2 });
    expect(s2.calls[1]).toMatch(/previous reply was rejected \(reason: /);

    const failed = await llmJson(stub(new Error('model not allowed')), { system: 's', user: 'u' }, schema);
    expect(failed).toEqual({ ok: false, error: 'model not allowed', attempts: 2 });
    const failed2 = await llmJson(stub('{}'), { system: 's', user: 'u' }, schema, 0);
    expect(failed2.ok).toBe(false);
    const thrownString = await llmJson({ complete: () => Promise.reject('boom') }, { system: 's', user: 'u' }, schema, 0);
    expect(thrownString).toMatchObject({ ok: false, error: 'boom' });
  });

  it('builds prompts that carry only the given facts', () => {
    const a = analyseEdit(blocks('# Billing', 'Contact the billing team.'), blocks('# Billing', 'Contact the sales team.'));
    const ch = a.llmCandidates[0]!;
    const p = claimPrompt(ch);
    expect(p.user).toContain('Section: Billing');
    expect(p.user).toContain('Before: Contact the billing team.');
    expect(claimCacheKey(ch)).toMatch(/^[0-9a-f]{8}$/);
    expect(claimPrompt({ ...ch, oldBlock: null, newBlock: null, oldSentence: null, newSentence: null }).user).toContain('Section: (none)');
    expect(rationalePrompt({ oldSentence: 'a', newSentence: null, suggestion: 'correction', signals: [] }).user).toContain('Signals: none');
    const d = draftPrompt({ customerName: null, subject: 's', attribute: 'a', oldText: null, newText: null, pageTitle: 'T', pageUrl: 'U', tone: 'warm' });
    expect(d.user).toContain('greet without a name');
    expect(ClaimJudgement.safeParse({ isFactualChange: true, subject: 's', attribute: 'a', oldClaim: 'o', newClaim: 'n', confidence: 0.5 }).success).toBe(true);
    expect(Rationale.safeParse({ reason: 'short' }).success).toBe(false);
    expect(DraftReply.safeParse({ draft: 'x'.repeat(30) }).success).toBe(true);
  });
});

describe('pipeline', () => {
  it('analyses an edit and builds a retraction target', () => {
    const a = analyseEdit(toBlocks({ format: 'adf', value: doc('# Refunds', 'Refunds within 30 days.') }), toBlocks({ format: 'storage', value: '<h2>Refunds</h2><p>Refunds within 14 days.</p>' }));
    expect(a.claims).toHaveLength(1);
    const t = retractionTarget(a.claims[0]!, { pageId: '1' }, '2026-11-01T00:00:00Z', null);
    expect(t).toMatchObject({ oldValueKey: 'dur:P30D', newValueKey: 'dur:P14D', correctedAt: null });
    const neg = retractionTarget({ oldValue: null, newValue: null, subjectTerms: [] }, { pageId: '1' }, 'x', 'y');
    expect(neg.oldValueKey).toBeNull();
  });
});
