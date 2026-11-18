/**
 * Normalise Confluence content (ADF, or storage-format XHTML via `storageToAdf`) into an ordered
 * list of text blocks. Each block is the unit the differ aligns on.
 *
 * - Headings set context for every block beneath them.
 * - Table rows become one block: "Header: cell | Header: cell", with the cells kept for subject context.
 * - Ordered lists keep their step numbers ("2.1. Open Settings").
 * - Marks are stripped; link targets are kept on the block.
 * - Panels, expands, layouts and bodied macros are flattened; an expand's title becomes context.
 */
import { hash, normaliseWhitespace } from './text.js';

export interface AdfNode {
  type: string;
  attrs?: Record<string, unknown>;
  content?: AdfNode[];
  text?: string;
  marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
}

export type BlockType = 'heading' | 'paragraph' | 'listItem' | 'tableRow' | 'tableHeader' | 'code' | 'card';

export interface TableCell {
  header: string | null;
  text: string;
}

export interface Block {
  /** Structural index path, e.g. "3/0/2". Stable within one version only. */
  path: string;
  type: BlockType;
  text: string;
  hash: string;
  /** Heading and expand-title context, outermost first. */
  context: string[];
  links: string[];
  cells?: TableCell[];
}

interface Ctx {
  headings: Array<{ level: number; text: string }>;
  extra: string[];
}

export function adfToBlocks(doc: AdfNode): Block[] {
  const out: Block[] = [];
  const ctx: Ctx = { headings: [], extra: [] };
  walkBlocks(doc.content ?? [], '', ctx, out, []);
  return out;
}

function contextOf(ctx: Ctx): string[] {
  return [...ctx.headings.map((h) => h.text), ...ctx.extra];
}

function push(out: Block[], path: string, type: BlockType, text: string, ctx: Ctx, links: string[], cells?: TableCell[]): void {
  const t = normaliseWhitespace(text);
  if (!t) return;
  const block: Block = { path, type, text: t, hash: hash(`${type}|${t}`), context: contextOf(ctx), links: dedupe(links) };
  if (cells) block.cells = cells;
  out.push(block);
}

function dedupe(xs: string[]): string[] {
  return [...new Set(xs)];
}

function walkBlocks(nodes: AdfNode[], prefix: string, ctx: Ctx, out: Block[], listNumbers: string[]): void {
  nodes.forEach((node, i) => {
    const path = prefix ? `${prefix}/${i}` : String(i);
    switch (node.type) {
      case 'heading': {
        const level = Number(node.attrs?.['level'] ?? 1);
        const { text, links } = inline(node.content ?? []);
        while (ctx.headings.length && (ctx.headings[ctx.headings.length - 1]?.level ?? 0) >= level) ctx.headings.pop();
        push(out, path, 'heading', text, ctx, links);
        const t = normaliseWhitespace(text);
        if (t) ctx.headings.push({ level, text: t });
        break;
      }
      case 'paragraph': {
        const { text, links } = inline(node.content ?? []);
        push(out, path, 'paragraph', text, ctx, links);
        break;
      }
      case 'bulletList':
      case 'orderedList': {
        const ordered = node.type === 'orderedList';
        const startAt = Number(node.attrs?.['order'] ?? 1);
        (node.content ?? []).forEach((item, j) => {
          const marker = ordered ? [...listNumbers, String(startAt + j)] : listNumbers;
          listItem(item, `${path}/${j}`, ctx, out, marker, ordered);
        });
        break;
      }
      case 'taskList':
      case 'decisionList':
        (node.content ?? []).forEach((item, j) => {
          const itemPath = `${path}/${j}`;
          if (item.type === 'taskList' || item.type === 'decisionList') {
            walkBlocks([item], itemPath, ctx, out, listNumbers);
            return;
          }
          const { text, links } = inline(item.content ?? []);
          push(out, itemPath, 'listItem', text, ctx, links);
        });
        break;
      case 'table':
        table(node, path, ctx, out);
        break;
      case 'codeBlock': {
        const text = (node.content ?? []).map((c) => c.text ?? '').join('');
        push(out, path, 'code', text, ctx, []);
        break;
      }
      case 'expand':
      case 'nestedExpand': {
        const title = normaliseWhitespace(String(node.attrs?.['title'] ?? ''));
        if (title) ctx.extra.push(title);
        walkBlocks(node.content ?? [], path, ctx, out, listNumbers);
        if (title) ctx.extra.pop();
        break;
      }
      case 'blockCard':
      case 'embedCard': {
        const url = String(node.attrs?.['url'] ?? '');
        if (url) push(out, path, 'card', url, ctx, [url]);
        break;
      }
      case 'rule':
      case 'mediaSingle':
      case 'mediaGroup':
      case 'media':
      case 'extension':
        break;
      default:
        // panel, blockquote, layoutSection, layoutColumn, bodiedExtension, doc, unknown containers
        if (node.content) walkBlocks(node.content, path, ctx, out, listNumbers);
    }
  });
}

function listItem(item: AdfNode, path: string, ctx: Ctx, out: Block[], marker: string[], ordered: boolean): void {
  const own: string[] = [];
  const links: string[] = [];
  const nested: Array<{ node: AdfNode; idx: number }> = [];
  (item.content ?? []).forEach((child, k) => {
    if (child.type === 'bulletList' || child.type === 'orderedList') nested.push({ node: child, idx: k });
    else if (child.type === 'paragraph' || child.type === 'heading') {
      const r = inline(child.content ?? []);
      own.push(r.text);
      links.push(...r.links);
    } else nested.push({ node: child, idx: k });
  });
  const prefix = ordered ? `${marker.join('.')}. ` : '';
  push(out, path, 'listItem', prefix + own.join(' '), ctx, links);
  for (const { node, idx } of nested) {
    if (node.type === 'bulletList' || node.type === 'orderedList') {
      walkBlocks([node], `${path}/${idx}`, ctx, out, ordered ? marker : []);
    } else walkBlocks([node], `${path}/${idx}`, ctx, out, []);
  }
}

function cellText(cell: AdfNode): { text: string; links: string[] } {
  const parts: string[] = [];
  const links: string[] = [];
  const visit = (n: AdfNode): void => {
    if (n.type === 'paragraph' || n.type === 'heading') {
      const r = inline(n.content ?? []);
      parts.push(r.text);
      links.push(...r.links);
    } else if (n.content) n.content.forEach(visit);
  };
  (cell.content ?? []).forEach(visit);
  return { text: normaliseWhitespace(parts.join(' ')), links };
}

function table(node: AdfNode, path: string, ctx: Ctx, out: Block[]): void {
  const rows = (node.content ?? []).filter((r) => r.type === 'tableRow');
  const first = rows[0];
  const headerRow = first && (first.content ?? []).length > 0 && (first.content ?? []).every((c) => c.type === 'tableHeader');
  const headers = headerRow ? (first?.content ?? []).map((c) => cellText(c).text) : [];
  rows.forEach((row, r) => {
    const rowPath = `${path}/${r}`;
    const cellsRaw = (row.content ?? []).map(cellText);
    if (headerRow && r === 0) {
      push(out, rowPath, 'tableHeader', headers.join(' | '), ctx, cellsRaw.flatMap((c) => c.links));
      return;
    }
    const cells: TableCell[] = cellsRaw.map((c, k) => ({ header: headers[k] || null, text: c.text }));
    const text = cells.map((c) => (c.header && c.text ? `${c.header}: ${c.text}` : c.text)).filter(Boolean).join(' | ');
    push(out, rowPath, 'tableRow', text, ctx, cellsRaw.flatMap((c) => c.links), cells);
  });
}

/** Flatten inline content to text, collecting link targets. */
export function inline(nodes: AdfNode[]): { text: string; links: string[] } {
  const parts: string[] = [];
  const links: string[] = [];
  for (const n of nodes) {
    switch (n.type) {
      case 'text': {
        parts.push(n.text ?? '');
        for (const m of n.marks ?? []) {
          const href = m.type === 'link' ? m.attrs?.['href'] : undefined;
          if (typeof href === 'string' && href) links.push(href);
        }
        break;
      }
      case 'hardBreak':
        parts.push(' ');
        break;
      case 'inlineCard': {
        const url = n.attrs?.['url'];
        if (typeof url === 'string' && url) {
          parts.push(url);
          links.push(url);
        }
        break;
      }
      case 'mention':
        parts.push(String(n.attrs?.['text'] ?? '').replace(/^@?/, '@'));
        break;
      case 'status':
        parts.push(String(n.attrs?.['text'] ?? ''));
        break;
      case 'date': {
        const ts = Number(n.attrs?.['timestamp']);
        if (Number.isFinite(ts)) parts.push(new Date(ts).toISOString().slice(0, 10));
        break;
      }
      case 'emoji':
        break;
      default:
        if (n.content) {
          const r = inline(n.content);
          parts.push(r.text);
          links.push(...r.links);
        }
    }
  }
  return { text: parts.join(''), links };
}

// ---------------------------------------------------------------------------------------------
// Storage format (XHTML) -> ADF-shaped tree. Tolerant tokenizer; no DOM available in Forge.

interface El {
  tag: string;
  attrs: Record<string, string>;
  children: Array<El | string>;
}

const VOID = new Set(['br', 'hr', 'img', 'col', 'ri:page', 'ri:url', 'ri:attachment', 'ri:user', 'ac:emoticon', 'ac:parameter-void']);

function parseXhtml(src: string): El {
  const root: El = { tag: '#root', attrs: {}, children: [] };
  const stack: El[] = [root];
  const re = /<!\[CDATA\[([\s\S]*?)\]\]>|<!--[\s\S]*?-->|<\/([\w:-]+)\s*>|<([\w:-]+)((?:\s+[\w:-]+(?:\s*=\s*(?:"[^"]*"|'[^']*'))?)*)\s*(\/?)>|([^<]+)|</g;
  for (let m = re.exec(src); m; m = re.exec(src)) {
    const top = stack[stack.length - 1]!;
    if (m[1] !== undefined) top.children.push(m[1]);
    else if (m[2]) {
      const tag = m[2].toLowerCase();
      const idx = stack.map((e) => e.tag).lastIndexOf(tag);
      if (idx > 0) stack.length = idx;
    } else if (m[3]) {
      const tag = m[3].toLowerCase();
      const attrs: Record<string, string> = {};
      for (const a of (m[4] ?? '').matchAll(/([\w:-]+)\s*=\s*(?:"([^"]*)"|'([^']*)')/g)) attrs[a[1]!.toLowerCase()] = decodeEntities(a[2] ?? a[3] ?? '');
      const el: El = { tag, attrs, children: [] };
      top.children.push(el);
      if (!m[5] && !VOID.has(tag)) stack.push(el);
    } else if (m[6] !== undefined) top.children.push(decodeEntities(m[6]));
    else top.children.push('<');
  }
  return root;
}

const ENTITIES: Record<string, string> = { amp: '&', lt: '<', gt: '>', quot: '"', apos: "'", nbsp: ' ', ndash: '-', mdash: '-', rsquo: "'", lsquo: "'", ldquo: '"', rdquo: '"', hellip: '...' };

function decodeEntities(s: string): string {
  return s.replace(/&(#x[0-9a-f]+|#\d+|\w+);/gi, (all, e: string) => {
    if (e[0] === '#') {
      const code = e[1] === 'x' || e[1] === 'X' ? parseInt(e.slice(2), 16) : parseInt(e.slice(1), 10);
      return Number.isFinite(code) ? String.fromCodePoint(code) : all;
    }
    return ENTITIES[e.toLowerCase()] ?? all;
  });
}

const BLOCK_TAGS = new Set(['p', 'h1', 'h2', 'h3', 'h4', 'h5', 'h6', 'ul', 'ol', 'table', 'pre', 'blockquote', 'div', 'ac:structured-macro', 'ac:layout', 'ac:layout-section', 'ac:layout-cell', 'ac:task-list', 'hr']);

/** Convert Confluence storage format to an ADF-shaped document, then use `adfToBlocks`. */
export function storageToAdf(xhtml: string, baseUrl = ''): AdfNode {
  return { type: 'doc', content: toBlocks(parseXhtml(xhtml).children, baseUrl) };
}

export function storageToBlocks(xhtml: string, baseUrl = ''): Block[] {
  return adfToBlocks(storageToAdf(xhtml, baseUrl));
}

function toBlocks(children: Array<El | string>, base: string): AdfNode[] {
  const out: AdfNode[] = [];
  let pendingInline: Array<El | string> = [];
  const flush = (): void => {
    const content = toInline(pendingInline, base);
    if (content.some((c) => (c.text ?? '').trim() || c.type !== 'text')) out.push({ type: 'paragraph', content });
    pendingInline = [];
  };
  for (const c of children) {
    if (typeof c === 'string' || !BLOCK_TAGS.has(c.tag)) {
      pendingInline.push(c);
      continue;
    }
    flush();
    const node = toBlock(c, base);
    if (Array.isArray(node)) out.push(...node);
    else if (node) out.push(node);
  }
  flush();
  return out;
}

function toBlock(el: El, base: string): AdfNode | AdfNode[] | null {
  const h = /^h([1-6])$/.exec(el.tag);
  if (h) return { type: 'heading', attrs: { level: Number(h[1]) }, content: toInline(el.children, base) };
  switch (el.tag) {
    case 'p':
      return { type: 'paragraph', content: toInline(el.children, base) };
    case 'ul':
    case 'ol': {
      const items = el.children.filter((c): c is El => typeof c !== 'string' && c.tag === 'li');
      const attrs = el.tag === 'ol' ? { order: Number(el.attrs['start'] ?? 1) } : undefined;
      const node: AdfNode = { type: el.tag === 'ol' ? 'orderedList' : 'bulletList', content: items.map((li) => ({ type: 'listItem', content: toBlocks(li.children, base) })) };
      if (attrs) node.attrs = attrs;
      return node;
    }
    case 'table': {
      const rows: El[] = [];
      const collect = (e: El): void => e.children.forEach((c) => typeof c !== 'string' && (c.tag === 'tr' ? rows.push(c) : collect(c)));
      collect(el);
      return {
        type: 'table',
        content: rows.map((tr) => ({
          type: 'tableRow',
          content: tr.children
            .filter((c): c is El => typeof c !== 'string' && (c.tag === 'td' || c.tag === 'th'))
            .map((cell) => ({ type: cell.tag === 'th' ? 'tableHeader' : 'tableCell', content: toBlocks(cell.children, base) })),
        })),
      };
    }
    case 'pre':
      return { type: 'codeBlock', content: [{ type: 'text', text: textOf(el) }] };
    case 'hr':
      return { type: 'rule' };
    case 'ac:structured-macro': {
      const name = el.attrs['ac:name'] ?? '';
      const body = el.children.find((c): c is El => typeof c !== 'string' && (c.tag === 'ac:rich-text-body' || c.tag === 'ac:plain-text-body'));
      if (name === 'code' || name === 'noformat') return { type: 'codeBlock', content: [{ type: 'text', text: body ? textOf(body) : '' }] };
      if (!body) return null;
      const content = body.tag === 'ac:plain-text-body' ? [{ type: 'paragraph', content: [{ type: 'text', text: textOf(body) }] }] : toBlocks(body.children, base);
      if (name === 'expand') {
        const title = el.children.find((c): c is El => typeof c !== 'string' && c.tag === 'ac:parameter' && c.attrs['ac:name'] === 'title');
        return { type: 'expand', attrs: { title: title ? textOf(title) : '' }, content };
      }
      return { type: 'panel', content };
    }
    case 'ac:task-list':
      return {
        type: 'taskList',
        content: el.children
          .filter((c): c is El => typeof c !== 'string' && c.tag === 'ac:task')
          .map((t) => {
            const body = t.children.find((c): c is El => typeof c !== 'string' && c.tag === 'ac:task-body');
            return { type: 'taskItem', content: body ? toInline(body.children, base) : [] };
          }),
      };
    default:
      // div, blockquote, layouts: containers
      return toBlocks(el.children, base);
  }
}

function textOf(el: El | string): string {
  return typeof el === 'string' ? el : el.children.map(textOf).join('');
}

function toInline(children: Array<El | string>, base: string, marks: AdfNode['marks'] = []): AdfNode[] {
  const out: AdfNode[] = [];
  for (const c of children) {
    if (typeof c === 'string') {
      const node: AdfNode = { type: 'text', text: c };
      if (marks && marks.length) node.marks = marks;
      out.push(node);
      continue;
    }
    if (c.tag === 'br') out.push({ type: 'hardBreak' });
    else if (c.tag === 'a') {
      const href = c.attrs['href'] ?? '';
      out.push(...toInline(c.children, base, href ? [...(marks ?? []), { type: 'link', attrs: { href } }] : marks));
    } else if (c.tag === 'ac:link') {
      const page = c.children.find((x): x is El => typeof x !== 'string' && x.tag === 'ri:page');
      const body = c.children.find((x): x is El => typeof x !== 'string' && (x.tag === 'ac:link-body' || x.tag === 'ac:plain-text-link-body'));
      const title = page?.attrs['ri:content-title'] ?? '';
      const space = page?.attrs['ri:space-key'] ?? '';
      const href = title ? `${base}/wiki/display/${encodeURIComponent(space)}/${encodeURIComponent(title).replace(/%20/g, '+')}` : '';
      const label = body ? textOf(body) : title;
      const node: AdfNode = { type: 'text', text: label };
      if (href) node.marks = [...(marks ?? []), { type: 'link', attrs: { href } }];
      out.push(node);
    } else if (c.tag === 'time') {
      const dt = c.attrs['datetime'];
      if (dt) out.push({ type: 'text', text: dt });
    } else if (c.tag === 'ac:structured-macro' && c.attrs['ac:name'] === 'status') {
      const title = c.children.find((x): x is El => typeof x !== 'string' && x.tag === 'ac:parameter' && x.attrs['ac:name'] === 'title');
      if (title) out.push({ type: 'status', attrs: { text: textOf(title) } });
    } else if (c.tag === 'ac:parameter' || c.tag === 'ac:emoticon' || c.tag === 'ac:image') {
      // non-text inline
    } else out.push(...toInline(c.children, base, marks));
  }
  return out;
}
