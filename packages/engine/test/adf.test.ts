import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { adfToBlocks, storageToBlocks, type AdfNode } from '../src/adf.js';

const fixture = (name: string): string => readFileSync(new URL(`../fixtures/${name}`, import.meta.url), 'utf8');
const adf = JSON.parse(fixture('refunds-v1.adf.json')) as AdfNode;

describe('adfToBlocks', () => {
  const blocks = adfToBlocks(adf);
  const texts = blocks.map((b) => b.text);

  it('produces ordered blocks with marks stripped', () => {
    expect(texts[0]).toBe('Refunds');
    expect(texts[1]).toBe('Customers can request a full refund within 14 days of purchase. See the billing FAQ.');
  });

  it('keeps link targets', () => {
    expect(blocks[1]?.links).toEqual(['https://acme.atlassian.net/wiki/spaces/KB/pages/1002/Billing+FAQ']);
  });

  it('flattens panels', () => {
    expect(texts).toContain('Refunds are paid to the original payment method within 5-10 business days.');
  });

  it('renders table rows with header context and keeps cells', () => {
    const rows = blocks.filter((b) => b.type === 'tableRow');
    expect(rows.map((r) => r.text)).toEqual(['Plan: Monthly | Refund window: 14 days', 'Plan: Annual | Refund window: 30 days']);
    expect(rows[1]?.cells).toEqual([
      { header: 'Plan', text: 'Annual' },
      { header: 'Refund window', text: '30 days' },
    ]);
    expect(rows[1]?.context).toEqual(['Refunds', 'Refund windows by plan']);
    expect(blocks.find((b) => b.type === 'tableHeader')?.text).toBe('Plan | Refund window');
  });

  it('keeps step numbers, including nested steps', () => {
    expect(texts).toContain('1. Open Billing.');
    expect(texts).toContain('2. Select the invoice.');
    expect(texts).toContain('2.1. Check the date is within the window.');
    expect(texts).toContain('3. Click Request refund. Contact @Billing Team if it fails.');
  });

  it('pops heading context at the same level', () => {
    const step = blocks.find((b) => b.text.startsWith('1. Open'));
    expect(step?.context).toEqual(['Refunds', 'How to request a refund']);
  });

  it('uses expand titles as context', () => {
    const b = blocks.find((x) => x.text === 'Add-ons are not refundable.');
    expect(b?.context).toEqual(['Refunds', 'How to request a refund', 'Exceptions']);
  });

  it('renders inline cards, dates and status', () => {
    const b = blocks.find((x) => x.text.startsWith('Related:'));
    expect(b?.text).toBe('Related: https://acme.atlassian.net/wiki/spaces/KB/pages/1003/Plan+limits Last reviewed 2025-11-12 CURRENT');
    expect(b?.links).toEqual(['https://acme.atlassian.net/wiki/spaces/KB/pages/1003/Plan+limits']);
  });

  it('keeps code, block cards and tasks, drops media and rules', () => {
    expect(blocks.find((b) => b.type === 'code')?.text).toBe('REFUND_WINDOW=14');
    expect(blocks.find((b) => b.type === 'card')?.links).toEqual(['https://acme.atlassian.net/wiki/x/AbCd']);
    expect(texts).toContain('Review quarterly');
  });

  it('hashes are stable and type-sensitive', () => {
    const again = adfToBlocks(adf);
    expect(again.map((b) => b.hash)).toEqual(blocks.map((b) => b.hash));
    expect(new Set(blocks.map((b) => b.hash)).size).toBe(blocks.length);
  });

  it('handles empty and odd documents', () => {
    expect(adfToBlocks({ type: 'doc' })).toEqual([]);
    expect(adfToBlocks({ type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: '   ' }] }] })).toEqual([]);
    const weird = adfToBlocks({
      type: 'doc',
      content: [
        { type: 'heading', content: [{ type: 'text', text: 'H' }] },
        { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'a' }] }] }] }] },
        { type: 'blockCard', attrs: {} },
        { type: 'expand', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'x' }] }] },
        { type: 'decisionList', content: [{ type: 'decisionList', content: [{ type: 'decisionItem', content: [{ type: 'text', text: 'd' }] }] }] },
        { type: 'paragraph', content: [{ type: 'date', attrs: { timestamp: 'nope' } }, { type: 'inlineCard', attrs: {} }, { type: 'mention', attrs: {} }, { type: 'text', text: 'ok', marks: [{ type: 'link' }] }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'outer' }] }, { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'inner' }] }] }] }, { type: 'panel', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'in panel' }] }] }] }] },
      ],
    });
    expect(weird.map((b) => b.text)).toEqual(['H', 'a', 'x', 'd', '@ok', 'outer', 'inner', 'in panel']);
  });
});

describe('storageToBlocks', () => {
  const blocks = storageToBlocks(fixture('refunds-v1.storage.xml'), 'https://acme.atlassian.net');
  const texts = blocks.map((b) => b.text);

  it('agrees with ADF on the content that matters for diffing', () => {
    const fromAdf = adfToBlocks(adf).filter((b) => b.type !== 'card' && !b.text.startsWith('Related:')).map((b) => b.text);
    for (const t of fromAdf) {
      if (t.startsWith('3. Click')) continue; // user mentions render differently in storage
      expect(texts).toContain(t);
    }
  });

  it('decodes entities and resolves page links', () => {
    expect(texts).toContain('Footer & notes - ABC &bogus;');
    const related = blocks.find((b) => b.text.startsWith('Related:'));
    expect(related?.text).toBe('Related: Plan limits Last reviewed 2025-11-12 CURRENT');
    expect(related?.links).toEqual(['https://acme.atlassian.net/wiki/display/KB/Plan+limits']);
  });

  it('handles stray markup without throwing', () => {
    expect(storageToBlocks('<p>a < b</p><p>unclosed <strong>bold').map((b) => b.text)).toEqual(['a < b', 'unclosed bold']);
    expect(storageToBlocks('loose text <pre>code</pre><ol start="3"><li>three</li></ol>').map((b) => b.text)).toEqual([
      'loose text',
      'code',
      '3. three',
    ]);
    expect(storageToBlocks('<ac:structured-macro ac:name="toc" />').length).toBe(0);
    expect(storageToBlocks('<ac:structured-macro ac:name="note"><ac:plain-text-body>plain</ac:plain-text-body></ac:structured-macro>').map((b) => b.text)).toEqual(['plain']);
    expect(storageToBlocks('<p><ac:link><ac:link-body>orphan</ac:link-body></ac:link> <ac:image /></p>').map((b) => b.text)).toEqual(['orphan']);
  });
});
