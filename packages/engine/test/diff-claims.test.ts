import { describe, expect, it } from 'vitest';
import { diffBlocks, pairInOrder, tokenDiff } from '../src/diff.js';
import { extractClaims, negationCount, subjectFor } from '../src/claims.js';
import { extractValues } from '../src/values.js';
import { blocks } from './helpers/doc.js';

const REFUND_V1 = 'Customers can request a full refund within 14 days of purchase. Refunds go to the original card.';
const REFUND_V2 = 'Customers can request a full refund within 30 days of purchase. Refunds go to the original card.';

describe('diffBlocks', () => {
  it('returns nothing for identical versions', () => {
    const b = blocks('# Refunds', REFUND_V1);
    expect(diffBlocks(b, b)).toEqual([]);
  });

  it('isolates the changed sentence inside a modified block', () => {
    const changes = diffBlocks(blocks('# Refunds', REFUND_V1), blocks('# Refunds', REFUND_V2));
    expect(changes).toHaveLength(1);
    expect(changes[0]).toMatchObject({
      kind: 'modified',
      oldSentence: 'Customers can request a full refund within 14 days of purchase.',
      newSentence: 'Customers can request a full refund within 30 days of purchase.',
    });
    expect(changes[0]!.similarity).toBeGreaterThan(0.8);
  });

  it('reports whole-block insertions and deletions', () => {
    const changes = diffBlocks(blocks('Intro.', 'Old paragraph here.'), blocks('Intro.', 'Brand new text about pricing.'));
    expect(changes.map((c) => c.kind).sort()).toEqual(['deleted', 'inserted']);
  });

  it('pairs a reworded sentence when it shares a value kind', () => {
    const changes = diffBlocks(blocks('Refunds take 30 days. Contact billing.'), blocks('You have two weeks to get a refund. Contact billing.'));
    expect(changes).toHaveLength(1);
    expect(changes[0]?.kind).toBe('modified');
  });

  it('pairs table rows by row label even when most cells change', () => {
    const v1 = blocks([['Plan', 'Refund window', 'Fee'], ['Annual', '30 days', '$0']]);
    const v2 = blocks([['Plan', 'Refund window', 'Fee'], ['Annual', '14 days', '$10']]);
    const changes = diffBlocks(v1, v2);
    expect(changes).toHaveLength(1);
    expect(changes[0]?.kind).toBe('modified');
  });

  it('survives moved blocks', () => {
    const v1 = blocks('# A', 'Alpha text one.', '# B', 'Beta 5 users.');
    const v2 = blocks('# B', 'Beta 10 users.', '# A', 'Alpha text one.');
    const changes = diffBlocks(v1, v2);
    expect(changes.some((c) => c.kind === 'modified' || c.kind === 'deleted')).toBe(true);
  });

  it('does not pair blocks of unrelated types', () => {
    const v1 = blocks('# Heading text');
    const v2 = blocks('Heading text');
    expect(diffBlocks(v1, v2).map((c) => c.kind).sort()).toEqual(['deleted', 'inserted']);
  });
});

describe('pairInOrder', () => {
  it('never crosses pairs', () => {
    const pairs = pairInOrder(['a', 'b'], ['b', 'a'], (x, y) => (x === y ? 1 : 0), 0.5);
    expect(pairs).toHaveLength(1);
  });
});

describe('tokenDiff', () => {
  it('marks the changed value only', () => {
    expect(tokenDiff('within 14 days of purchase', 'within 30 days of purchase')).toEqual([
      { op: 'eq', text: 'within ' },
      { op: 'del', text: '14 ' },
      { op: 'ins', text: '30 ' },
      { op: 'eq', text: 'days of purchase' },
    ]);
  });

  it('handles pure insertions and deletions', () => {
    expect(tokenDiff('', 'new')).toEqual([{ op: 'ins', text: 'new' }]);
    expect(tokenDiff('old', '')).toEqual([{ op: 'del', text: 'old' }]);
  });
});

describe('extractClaims', () => {
  const run = (a: Parameters<typeof blocks>, b: Parameters<typeof blocks>) => extractClaims(diffBlocks(blocks(...a), blocks(...b)));

  it('extracts a duration correction with subject and context', () => {
    const { claims } = run(['# Refunds', REFUND_V1], ['# Refunds', REFUND_V2]);
    expect(claims).toHaveLength(1);
    const c = claims[0]!;
    expect(c.kind).toBe('duration');
    expect(c.oldValue?.key).toBe('dur:P14D');
    expect(c.newValue?.key).toBe('dur:P30D');
    expect(c.subject).toBe('full refund');
    expect(c.attribute).toBe('duration');
    expect(c.subjectTerms).toEqual([
      { term: 'refund', weight: 1 },
      { term: 'full', weight: 0.5 },
    ]);
    expect(c.context).toEqual(['Refunds']);
    expect(c.confidence).toBeGreaterThan(0.9);
  });

  it('uses table header and row label as the subject', () => {
    const { claims } = run(
      ['# Refund windows', [['Plan', 'Refund window'], ['Annual', '30 days']]],
      ['# Refund windows', [['Plan', 'Refund window'], ['Annual', '14 days']]],
    );
    expect(claims).toHaveLength(1);
    expect(claims[0]).toMatchObject({ subject: 'refund window (annual)', attribute: 'Refund window' });
    expect(claims[0]?.subjectTerms.find((t) => t.term === 'annual')?.weight).toBe(0.5);
  });

  it('extracts tier changes (non-numeric enumerations)', () => {
    const { claims } = run(['SSO is available on Standard.'], ['SSO is available on Premium.']);
    expect(claims[0]).toMatchObject({ kind: 'tier', attribute: 'plan' });
    expect(claims[0]?.oldValue?.key).toBe('tier:standard');
    expect(claims[0]?.newValue?.key).toBe('tier:premium');
    expect(claims[0]?.subject).toBe('sso');
  });

  it('extracts qualifier-only changes', () => {
    const { claims } = run(['Refunds within 30 days.'], ['Refunds after 30 days.']);
    expect(claims[0]?.kind).toBe('qualifier');
    expect(claims[0]?.oldValue?.qualifier).toBe('max');
    expect(claims[0]?.newValue?.qualifier).toBeNull();
  });

  it('extracts negation flips', () => {
    const { claims } = run(['Add-ons are refundable.'], ['Add-ons are not refundable.']);
    expect(claims[0]).toMatchObject({ kind: 'negation', attribute: 'availability', oldValue: null });
    expect(claims[0]?.subject).toBe('add-ons refundable');
  });

  it('flags removed values with low confidence', () => {
    const { claims } = run(['Intro.', 'Phone support: +1 555 123 4567.'], ['Intro.']);
    expect(claims).toHaveLength(1);
    expect(claims[0]?.newValue).toBeNull();
    expect(claims[0]?.confidence).toBeLessThan(0.5);
  });

  it('flags a value dropped from a modified sentence', () => {
    const { claims } = run(['Plans include 5 users and 10 projects.'], ['Plans include 10 projects and more.']);
    expect(claims.find((c) => c.oldValue?.key === 'qty:user:5')?.newValue).toBeNull();
  });

  it('pairs multiple same-kind changes positionally with lower confidence', () => {
    const { claims } = run(['Monthly: 14 days, annual: 30 days.'], ['Monthly: 7 days, annual: 60 days.']);
    expect(claims.map((c) => [c.oldValue?.key, c.newValue?.key])).toEqual([
      ['dur:P14D', 'dur:P7D'],
      ['dur:P30D', 'dur:P60D'],
    ]);
    expect(claims[0]?.confidence).toBe(0.7);
  });

  it('ignores insertions and pure rewording with the same values', () => {
    expect(run(['A.'], ['A.', 'Refunds take 30 days.']).claims).toEqual([]);
    const r = run(['Refunds take 14 days.'], ['Refunds take two weeks.']);
    expect(r.claims).toEqual([]);
    expect(r.llmCandidates).toEqual([]);
  });

  it('sends unexplained wording changes to the LLM queue', () => {
    const r = run(['Contact the billing team for refunds.'], ['Contact the sales team for refunds.']);
    expect(r.claims).toEqual([]);
    expect(r.llmCandidates).toHaveLength(1);
  });
});

describe('helpers', () => {
  it('counts negations', () => {
    expect(negationCount("You can't and won't, not ever.")).toBe(3);
  });

  it('gives both ends of a range the same subject, never the time zone', () => {
    const [b] = blocks('x');
    for (const text of ['Our support team answers requests 9am-5pm ET, Monday to Friday.', 'Our support team answers requests from 9am to 5pm ET.']) {
      const subjects = extractValues(text).filter((v) => v.kind === 'time').map((v) => subjectFor(text, v, b!).subject);
      expect(new Set(subjects)).toEqual(new Set(['support team answers requests']));
    }
  });

  it('falls back to the right-hand run and then the whole sentence', () => {
    const [b] = blocks('x');
    const v = { key: 'dur:P30D', kind: 'duration' as const, qualifier: null, raw: '30 days', start: 0, end: 7 };
    expect(subjectFor('30 days refund window applies.', v, b!).subject).toBe('refund window');
    const v2 = { ...v, start: 3, end: 10 };
    expect(subjectFor('of 30 days.', v2, b!).subject).toBe('');
  });
});

describe('table subjects where the header is the unit', () => {
  it('makes the row label the primary subject term', () => {
    const { claims } = extractClaims(
      diffBlocks(blocks('# Plan limits', [['Plan', 'Users'], ['Standard', '5']]), blocks('# Plan limits', [['Plan', 'Users'], ['Standard', '10']])),
    );
    expect(claims[0]?.oldValue?.key).toBe('qty:user:5');
    expect(claims[0]?.subject).toBe('users (standard)');
    expect(claims[0]?.subjectTerms.find((t) => t.term === 'standard')?.weight).toBe(1);
    expect(claims[0]?.subjectTerms.find((t) => t.term === 'user')?.weight).toBe(0.5);
  });
});
