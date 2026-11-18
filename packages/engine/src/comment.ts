/**
 * Index one JSM comment: plain text, KB links, value tokens, term frequencies and the
 * evidence snippets we are allowed to store (+-240 chars around each match).
 */
import { inline, type AdfNode } from './adf.js';
import { parseLink, type ParsedLink } from './links.js';
import { hash, normaliseWhitespace, snippetWindow, termFrequencies } from './text.js';
import { extractValues, type ValueOptions, type ValueToken } from './values.js';

export type AuthorKind = 'agent' | 'customer' | 'app' | 'automation' | 'unknown';

export interface IndexedComment {
  text: string;
  bodyHash: string;
  links: ParsedLink[];
  values: ValueToken[];
  terms: Map<string, number>;
  termCount: number;
}

/** Index an ADF comment body or a plain-text / wiki-markup body. */
export function indexComment(body: AdfNode | string, options: ValueOptions = {}): IndexedComment {
  const { text, cardUrls, linkUrls } = typeof body === 'string' ? fromText(body) : fromAdf(body);
  const links: ParsedLink[] = [];
  const seen = new Set<string>();
  for (const [urls, card] of [[cardUrls, true], [linkUrls, false]] as const) {
    for (const url of urls) {
      if (seen.has(url)) continue;
      seen.add(url);
      const p = parseLink(url, card);
      if (p) links.push(p);
    }
  }
  const terms = termFrequencies(text);
  let termCount = 0;
  for (const n of terms.values()) termCount += n;
  return { text, bodyHash: hash(text), links, values: extractValues(text, options), terms, termCount };
}

function fromText(body: string): { text: string; cardUrls: string[]; linkUrls: string[] } {
  // Wiki markup [label|url] and [url]: keep the label in text, the url as a link.
  const linkUrls: string[] = [];
  const text = normaliseWhitespace(
    body.replace(/\[([^\]|]*)\|(https?:\/\/[^\]\s]+)(?:\|[^\]]*)?\]/g, (_all, label: string, url: string) => {
      linkUrls.push(url);
      return label || url;
    }),
  );
  for (const m of text.matchAll(/https?:\/\/[^\s<>"'`\]]+/g)) linkUrls.push(m[0].replace(/[.,;:!?)]+$/, ''));
  return { text, cardUrls: [], linkUrls };
}

function fromAdf(doc: AdfNode): { text: string; cardUrls: string[]; linkUrls: string[] } {
  const parts: string[] = [];
  const cardUrls: string[] = [];
  const linkUrls: string[] = [];
  const visit = (n: AdfNode): void => {
    if (n.type === 'inlineCard' || n.type === 'blockCard' || n.type === 'embedCard') {
      const url = n.attrs?.['url'];
      if (typeof url === 'string') cardUrls.push(url);
    }
    if (n.type === 'paragraph' || n.type === 'heading' || n.type === 'listItem' || n.type === 'tableCell') {
      for (const c of n.content ?? []) {
        const url = c.type === 'inlineCard' ? c.attrs?.['url'] : undefined;
        if (typeof url === 'string') cardUrls.push(url);
      }
      const r = inline(n.content ?? []);
      parts.push(r.text);
      linkUrls.push(...r.links);
      // nested blocks inside list items / cells
      for (const c of n.content ?? []) if (c.content && !isInline(c)) visit(c);
      return;
    }
    if (n.type === 'blockCard' || n.type === 'embedCard') {
      const url = n.attrs?.['url'];
      if (typeof url === 'string') parts.push(url);
    }
    if (n.type === 'codeBlock') parts.push((n.content ?? []).map((c) => c.text ?? '').join(''));
    else for (const c of n.content ?? []) visit(c);
  };
  visit(doc);
  return { text: normaliseWhitespace(parts.filter(Boolean).join('\n')), cardUrls, linkUrls: linkUrls.filter((u) => !cardUrls.includes(u)) };
}

const INLINE = new Set(['text', 'hardBreak', 'inlineCard', 'mention', 'emoji', 'status', 'date']);
function isInline(n: AdfNode): boolean {
  return INLINE.has(n.type);
}

/**
 * Merge +-radius windows around the given spans into evidence snippets. Only these windows are
 * persisted; the rest of the comment is discarded after indexing.
 */
export function evidenceSnippets(text: string, spans: Array<{ start: number; end: number }>, radius = 240): Array<{ text: string; offset: number }> {
  const windows = spans
    .map((s) => snippetWindow(text, s.start, s.end, radius))
    .map((w) => ({ start: w.offset, end: w.offset + w.text.length }))
    .sort((a, b) => a.start - b.start);
  const merged: Array<{ start: number; end: number }> = [];
  for (const w of windows) {
    const last = merged[merged.length - 1];
    if (last && w.start <= last.end) last.end = Math.max(last.end, w.end);
    else merged.push({ ...w });
  }
  return merged.map((w) => ({ text: text.slice(w.start, w.end), offset: w.start }));
}

export interface AuthorSignals {
  accountType?: string | null; // 'atlassian' | 'app' | 'customer'
  isServiceDeskAgent?: boolean | null;
  isReporterOrParticipant?: boolean | null;
  viaAutomation?: boolean | null;
}

/** Customer-authored text never counts as something we told the customer. */
export function classifyAuthor(s: AuthorSignals): AuthorKind {
  if (s.viaAutomation) return 'automation';
  if (s.accountType === 'app') return 'app';
  if (s.accountType === 'customer') return 'customer';
  if (s.isServiceDeskAgent) return 'agent';
  if (s.isReporterOrParticipant) return 'customer';
  return 'unknown';
}
