/**
 * Recognise links to knowledge-base pages inside comments: Confluence page URLs, legacy
 * `display/` and `viewpage.action` URLs, tiny links (`/wiki/x/AbCd`), JSM help-center article
 * URLs, and smart links (inline/block cards). Every parsed link yields a page id when the URL
 * carries one; `display/` links carry a space key and title the caller resolves.
 */

export type LinkKind = 'confluence' | 'help_center' | 'short' | 'smart_link';

export interface ParsedLink {
  url: string;
  kind: LinkKind;
  host: string;
  pageId: string | null;
  spaceKey: string | null;
  title: string | null;
}

export function parseLink(url: string, fromCard = false): ParsedLink | null {
  let u: URL;
  try {
    u = new URL(url);
  } catch {
    return null;
  }
  const base = { url, host: u.host.toLowerCase() };
  const path = u.pathname;
  const kindFor = (k: LinkKind): LinkKind => (fromCard ? 'smart_link' : k);

  let m = /\/wiki\/spaces\/([^/]+)\/pages\/(?:edit-v2\/|edit\/)?(\d+)(?:\/([^/?#]*))?/.exec(path);
  if (m) return { ...base, kind: kindFor('confluence'), pageId: m[2]!, spaceKey: decodeURIComponent(m[1]!), title: m[3] ? decodeTitle(m[3]) : null };

  m = /\/wiki\/spaces\/([^/]+)\/overview/.exec(path);
  if (m) return null;

  if (/\/pages\/viewpage\.action$/.test(path) && u.searchParams.get('pageId')) {
    return { ...base, kind: kindFor('confluence'), pageId: u.searchParams.get('pageId'), spaceKey: null, title: null };
  }

  m = /\/wiki\/display\/([^/]+)\/([^/?#]+)/.exec(path);
  if (m) return { ...base, kind: kindFor('confluence'), pageId: null, spaceKey: decodeURIComponent(m[1]!), title: decodeTitle(m[2]!) };

  m = /\/wiki\/x\/([A-Za-z0-9_-]+)/.exec(path);
  if (m) return { ...base, kind: kindFor('short'), pageId: decodeTinyLink(m[1]!), spaceKey: null, title: null };

  m = /\/servicedesk\/customer\/(?:portal\/\d+\/)?(?:article|kb\/view)\/(\d+)/.exec(path);
  if (m) return { ...base, kind: kindFor('help_center'), pageId: m[1]!, spaceKey: null, title: null };

  m = /\/help\/[^?#]*\/articles?\/(\d+)/.exec(path);
  if (m) return { ...base, kind: kindFor('help_center'), pageId: m[1]!, spaceKey: null, title: null };

  return null;
}

function decodeTitle(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw.replace(/\+/g, ' ');
  }
}

const B64 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';

/**
 * Confluence tiny links are the page id as little-endian bytes, base64 encoded, with trailing
 * 'A' and '=' removed and '/'->'-', '+'->'_'. (Phase 0 probe 4 confirms against a live site.)
 */
export function decodeTinyLink(tiny: string): string | null {
  const s = tiny.replace(/-/g, '/').replace(/_/g, '+').padEnd(12, 'A');
  const bits: number[] = [];
  for (const ch of s) {
    const v = B64.indexOf(ch);
    if (v < 0) return null;
    bits.push(v);
  }
  const bytes: number[] = [];
  for (let i = 0; i + 3 < bits.length; i += 4) {
    const n = (bits[i]! << 18) | (bits[i + 1]! << 12) | (bits[i + 2]! << 6) | bits[i + 3]!;
    bytes.push((n >> 16) & 255, (n >> 8) & 255, n & 255);
  }
  let id = 0n;
  for (let i = 7; i >= 0; i--) id = (id << 8n) | BigInt(bytes[i] ?? 0);
  return id > 0n ? id.toString() : null;
}

export function encodeTinyLink(pageId: string): string {
  let id = BigInt(pageId);
  const bytes: number[] = [];
  for (let i = 0; i < 8; i++) {
    bytes.push(Number(id & 255n));
    id >>= 8n;
  }
  bytes.push(0); // pad to 9 bytes -> 12 chars
  let out = '';
  for (let i = 0; i < 9; i += 3) {
    const n = (bytes[i]! << 16) | (bytes[i + 1]! << 8) | bytes[i + 2]!;
    out += B64[(n >> 18) & 63]! + B64[(n >> 12) & 63]! + B64[(n >> 6) & 63]! + B64[n & 63]!;
  }
  return out.replace(/A+$/, '').replace(/\//g, '-').replace(/\+/g, '_');
}

/** Does this parsed link point at the given page (by id, or by space key + title)? */
export function linkTargetsPage(link: ParsedLink, page: { pageId: string; spaceKey?: string | null; title?: string | null }): boolean {
  if (link.pageId) return link.pageId === page.pageId;
  if (link.title && page.title && link.spaceKey && page.spaceKey) {
    return link.spaceKey.toLowerCase() === page.spaceKey.toLowerCase() && link.title.toLowerCase() === page.title.toLowerCase();
  }
  return false;
}
