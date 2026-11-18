import { describe, expect, it } from 'vitest';
import fc from 'fast-check';
import { decodeTinyLink, encodeTinyLink, linkTargetsPage, parseLink } from '../src/links.js';
import { classifyAuthor, evidenceSnippets, indexComment } from '../src/comment.js';
import type { AdfNode } from '../src/adf.js';

const SITE = 'https://acme.atlassian.net';

describe('parseLink', () => {
  it.each([
    [`${SITE}/wiki/spaces/KB/pages/1001/Refunds`, 'confluence', '1001', 'KB', 'Refunds'],
    [`${SITE}/wiki/spaces/KB/pages/1001`, 'confluence', '1001', 'KB', null],
    [`${SITE}/wiki/spaces/KB/pages/edit-v2/1001`, 'confluence', '1001', 'KB', null],
    [`${SITE}/wiki/spaces/KB/pages/1001/Refund+policy?focusedCommentId=1`, 'confluence', '1001', 'KB', 'Refund policy'],
    [`${SITE}/wiki/pages/viewpage.action?pageId=1001`, 'confluence', '1001', null, null],
    [`${SITE}/wiki/display/KB/Refund+policy`, 'confluence', null, 'KB', 'Refund policy'],
    [`${SITE}/servicedesk/customer/portal/2/article/1001`, 'help_center', '1001', null, null],
    [`${SITE}/servicedesk/customer/kb/view/1001`, 'help_center', '1001', null, null],
    [`${SITE}/help/en/articles/1001`, 'help_center', '1001', null, null],
  ])('%s', (url, kind, pageId, spaceKey, title) => {
    expect(parseLink(url)).toMatchObject({ kind, pageId, spaceKey, title });
  });

  it('marks smart links', () => {
    expect(parseLink(`${SITE}/wiki/spaces/KB/pages/1001`, true)?.kind).toBe('smart_link');
  });

  it('ignores non-page URLs and junk', () => {
    expect(parseLink('not a url')).toBeNull();
    expect(parseLink(`${SITE}/wiki/spaces/KB/overview`)).toBeNull();
    expect(parseLink('https://example.com/refunds')).toBeNull();
  });

  it('decodes bad percent-encoding without throwing', () => {
    expect(parseLink(`${SITE}/wiki/display/KB/100%+sure`)?.title).toBe('100% sure');
  });

  it('round-trips tiny links', () => {
    expect(encodeTinyLink('65601')).toBe('QQAB');
    expect(decodeTinyLink('QQAB')).toBe('65601');
    expect(parseLink(`${SITE}/wiki/x/QQAB`)).toMatchObject({ kind: 'short', pageId: '65601' });
    fc.assert(fc.property(fc.bigInt({ min: 1n, max: 2n ** 53n }), (n) => decodeTinyLink(encodeTinyLink(n.toString())) === n.toString()));
    expect(decodeTinyLink('***')).toBeNull();
    expect(decodeTinyLink('')).toBeNull();
  });

  it('matches pages by id or by space and title', () => {
    const page = { pageId: '1001', spaceKey: 'KB', title: 'Refund policy' };
    expect(linkTargetsPage(parseLink(`${SITE}/wiki/display/kb/refund+policy`)!, page)).toBe(true);
    expect(linkTargetsPage(parseLink(`${SITE}/wiki/spaces/KB/pages/1002`)!, page)).toBe(false);
    expect(linkTargetsPage(parseLink(`${SITE}/wiki/display/KB/Other`)!, { pageId: '1001' })).toBe(false);
  });
});

describe('indexComment', () => {
  it('indexes a plain-text comment with wiki-markup links', () => {
    const c = indexComment(`Hi Sam, you can get a refund within 30 days. See [Refunds|${SITE}/wiki/spaces/KB/pages/1001/Refunds] for details.`);
    expect(c.text).toBe('Hi Sam, you can get a refund within 30 days. See Refunds for details.');
    expect(c.links.map((l) => [l.kind, l.pageId])).toEqual([['confluence', '1001']]);
    expect(c.values.map((v) => v.key)).toEqual(['dur:P30D']);
    expect(c.terms.get('refund')).toBe(2);
    expect(c.termCount).toBeGreaterThan(3);
    expect(c.bodyHash).toMatch(/^[0-9a-f]{8}$/);
  });

  it('indexes bare URLs in text', () => {
    const c = indexComment(`Details: ${SITE}/servicedesk/customer/portal/2/article/1001.`);
    expect(c.links[0]).toMatchObject({ kind: 'help_center', pageId: '1001' });
  });

  it('indexes ADF comments with smart links, link marks, lists and code', () => {
    const body: AdfNode = {
      type: 'doc',
      content: [
        { type: 'paragraph', content: [{ type: 'text', text: 'Refunds are available for 30 days. ' }, { type: 'inlineCard', attrs: { url: `${SITE}/wiki/spaces/KB/pages/1001` } }] },
        { type: 'bulletList', content: [{ type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'policy', marks: [{ type: 'link', attrs: { href: `${SITE}/wiki/x/QQAB` } }] }] }] }] },
        { type: 'blockCard', attrs: { url: `${SITE}/wiki/spaces/KB/pages/1003` } },
        { type: 'codeBlock', content: [{ type: 'text', text: 'ref 42' }] },
        { type: 'table', content: [{ type: 'tableRow', content: [{ type: 'tableCell', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'cell' }] }] }] }] },
      ],
    };
    const c = indexComment(body);
    expect(c.links.map((l) => [l.kind, l.pageId])).toEqual([
      ['smart_link', '1001'],
      ['smart_link', '1003'],
      ['short', '65601'],
    ]);
    expect(c.text).toContain('Refunds are available for 30 days.');
    expect(c.text).toContain('ref 42');
    expect(c.text).toContain('cell');
  });
});

describe('evidenceSnippets', () => {
  it('merges overlapping windows', () => {
    const text = 'a '.repeat(400) + 'thirty days ' + 'b '.repeat(10) + 'refund ' + 'c '.repeat(400);
    const i = text.indexOf('thirty');
    const j = text.indexOf('refund');
    const snips = evidenceSnippets(text, [{ start: i, end: i + 11 }, { start: j, end: j + 6 }], 50);
    expect(snips).toHaveLength(1);
    expect(snips[0]!.text).toContain('thirty days');
    expect(snips[0]!.text).toContain('refund');
    expect(snips[0]!.text.length).toBeLessThan(200);
    expect(evidenceSnippets(text, [{ start: 10, end: 12 }, { start: 1500, end: 1502 }], 20)).toHaveLength(2);
  });
});

describe('classifyAuthor', () => {
  it.each([
    [{ viaAutomation: true, accountType: 'atlassian' }, 'automation'],
    [{ accountType: 'app' }, 'app'],
    [{ accountType: 'customer' }, 'customer'],
    [{ accountType: 'atlassian', isServiceDeskAgent: true }, 'agent'],
    [{ accountType: 'atlassian', isReporterOrParticipant: true }, 'customer'],
    [{}, 'unknown'],
  ] as const)('%o -> %s', (signals, kind) => expect(classifyAuthor(signals)).toBe(kind));
});
