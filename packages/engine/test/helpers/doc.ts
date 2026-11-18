import { adfToBlocks, type AdfNode, type Block } from '../../src/adf.js';

/** Tiny ADF builder for tests: strings are paragraphs, `#`-prefixed strings are h2 headings, arrays are tables. */
export type Spec = string | string[][];

export function doc(...items: Spec[]): AdfNode {
  return {
    type: 'doc',
    content: items.map((it): AdfNode => {
      if (Array.isArray(it)) {
        return {
          type: 'table',
          content: it.map((row, r) => ({
            type: 'tableRow',
            content: row.map((cell) => ({ type: r === 0 ? 'tableHeader' : 'tableCell', content: [para(cell)] })),
          })),
        };
      }
      if (it.startsWith('# ')) return { type: 'heading', attrs: { level: 2 }, content: [{ type: 'text', text: it.slice(2) }] };
      return para(it);
    }),
  };
}

function para(text: string): AdfNode {
  return { type: 'paragraph', content: [{ type: 'text', text }] };
}

export function blocks(...items: Spec[]): Block[] {
  return adfToBlocks(doc(...items));
}
