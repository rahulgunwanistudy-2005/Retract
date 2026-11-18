/**
 * Value normalisation: turn the facts inside a sentence into canonical keys so that
 * "fourteen days", "2 weeks", "14-day" and "within 14 calendar days" all become `dur:P14D`.
 *
 * Key grammar (see docs/DECISIONS.md D4): `kind:payload`. The qualifier ("up to", "at least")
 * is kept separately so a comment saying "30 days" still matches a page saying "up to 30 days".
 */

export type ValueKind =
  | 'duration'
  | 'money'
  | 'percent'
  | 'quantity'
  | 'size'
  | 'date'
  | 'time'
  | 'days'
  | 'version'
  | 'tier'
  | 'url'
  | 'email'
  | 'phone';

export type Qualifier = 'max' | 'min' | 'approx';

export interface ValueToken {
  /** Base key without qualifier, e.g. `dur:P14D`. This is what comment_value indexes. */
  key: string;
  kind: ValueKind;
  qualifier: Qualifier | null;
  /** Exact source text of the match (including the qualifier words). */
  raw: string;
  start: number;
  end: number;
}

export interface ValueOptions {
  /** Plan and tier names for this site, e.g. ["Free", "Standard", "Premium", "Enterprise"]. */
  tierVocabulary?: readonly string[];
  /** Currency used for a bare "$". */
  dollarCurrency?: string;
  /** How to read 03/04/2026. */
  dateOrder?: 'MDY' | 'DMY';
}

export const DEFAULT_TIERS = ['Free', 'Starter', 'Basic', 'Standard', 'Pro', 'Professional', 'Premium', 'Business', 'Enterprise'];

export function fullKey(t: Pick<ValueToken, 'key' | 'qualifier'>): string {
  return t.qualifier ? `${t.key}@${t.qualifier}` : t.key;
}

export function kindOfKey(key: string): ValueKind | null {
  const prefix = key.slice(0, key.indexOf(':'));
  return (PREFIX_TO_KIND as Record<string, ValueKind | undefined>)[prefix] ?? null;
}

const PREFIX_TO_KIND = {
  dur: 'duration',
  money: 'money',
  pct: 'percent',
  qty: 'quantity',
  size: 'size',
  date: 'date',
  time: 'time',
  days: 'days',
  ver: 'version',
  tier: 'tier',
  url: 'url',
  email: 'email',
  phone: 'phone',
} as const;

// ---------------------------------------------------------------------------------------------
// Numbers

const UNITS_WORDS: Record<string, number> = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, thirteen: 13, fourteen: 14, fifteen: 15, sixteen: 16, seventeen: 17,
  eighteen: 18, nineteen: 19,
};
const TENS_WORDS: Record<string, number> = {
  twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, seventy: 70, eighty: 80, ninety: 90,
};

const UNIT_ALT = Object.keys(UNITS_WORDS).join('|');
const TENS_ALT = Object.keys(TENS_WORDS).join('|');
const SMALL_WORD = `(?:(?:${TENS_ALT})(?:[- ](?:one|two|three|four|five|six|seven|eight|nine))?|${UNIT_ALT})`;
const WORD_NUM = `(?:(?:${SMALL_WORD}|a) hundred(?: and ${SMALL_WORD})?|${SMALL_WORD})`;
const DIGIT_NUM = `(?:\\d{1,3}(?:,\\d{3})+(?:\\.\\d+)?|\\d+(?:\\.\\d+)?)`;
const NUM = `(?:${DIGIT_NUM}|${WORD_NUM})`;

/** Parse digits ("1,200.5") or English number words ("twenty-one", "a hundred"). */
export function parseNumber(raw: string): number | null {
  const s = raw.trim().toLowerCase();
  if (/^[\d,]+(\.\d+)?$/.test(s)) return Number(s.replace(/,/g, ''));
  if (s === 'a' || s === 'an') return 1;
  const hundred = /^(.+?) hundred(?: and (.+))?$/.exec(s);
  if (hundred) {
    const head = hundred[1] === 'a' ? 1 : parseSmall(hundred[1] ?? '');
    const tail = hundred[2] ? parseSmall(hundred[2]) : 0;
    return head === null || tail === null ? null : head * 100 + tail;
  }
  return parseSmall(s);
}

function parseSmall(s: string): number | null {
  if (s in UNITS_WORDS) return UNITS_WORDS[s] ?? null;
  const m = /^([a-z]+)(?:[- ]([a-z]+))?$/.exec(s);
  if (!m) return null;
  const tens = TENS_WORDS[m[1] ?? ''];
  if (tens === undefined) return null;
  if (!m[2]) return tens;
  const unit = UNITS_WORDS[m[2]];
  return unit === undefined || unit === 0 || unit > 9 ? null : tens + unit;
}

/** Shortest decimal representation: 14 -> "14", 99.90 -> "99.9". */
function fmt(n: number): string {
  return Number.isInteger(n) ? String(n) : String(Number(n.toFixed(6)));
}

// ---------------------------------------------------------------------------------------------
// Qualifiers

const QUAL_PREFIX =
  '(?:\\b(?<qual>up to|within|no more than|not more than|no longer than|at most|a maximum of|maximum of|maximum|max\\.?|' +
  'less than|fewer than|under|at least|a minimum of|minimum of|minimum|min\\.?|more than|over|' +
  'approximately|approx\\.?|about|around|roughly)|(?<tilde>~))?\\s*';
const QUAL_SUFFIX = '(?:\\s*(?<qualsuf>or more|or longer|or less|or fewer|or shorter|\\+))?';

function qualifierOf(prefix: string | undefined, suffix: string | undefined): Qualifier | null {
  const p = (prefix ?? '').toLowerCase().replace(/\.$/, '');
  const s = (suffix ?? '').toLowerCase();
  if (s === 'or more' || s === 'or longer' || s === '+') return 'min';
  if (s === 'or less' || s === 'or fewer' || s === 'or shorter') return 'max';
  if (!p) return null;
  if (/^(up to|within|no more than|not more than|no longer than|at most|a maximum of|maximum of|maximum|max|less than|fewer than|under)$/.test(p)) return 'max';
  if (/^(at least|a minimum of|minimum of|minimum|min|more than|over)$/.test(p)) return 'min';
  return 'approx';
}

// ---------------------------------------------------------------------------------------------
// Extractors. Each returns candidate matches over the whole text; the driver keeps the first
// non-overlapping match in extractor order, so more specific patterns run first.

interface Candidate {
  key: string;
  kind: ValueKind;
  qualifier: Qualifier | null;
  start: number;
  end: number;
}

type Extractor = (text: string, opts: Required<ValueOptions>) => Candidate[];

function* matches(re: RegExp, text: string): Generator<RegExpExecArray> {
  const g = new RegExp(re.source, re.flags.includes('g') ? re.flags : re.flags + 'g');
  for (let m = g.exec(text); m; m = g.exec(text)) {
    if (m[0].length === 0) {
      g.lastIndex++;
      continue;
    }
    yield m;
  }
}

/** Leading whitespace a pattern consumed (from an empty optional qualifier) is not part of the value. */
function span(m: RegExpExecArray): { start: number; end: number } {
  const lead = m[0].length - m[0].trimStart().length;
  const trail = m[0].length - m[0].trimEnd().length;
  return { start: m.index + lead, end: m.index + m[0].length - trail };
}

const extractUrl: Extractor = (text) => {
  const out: Candidate[] = [];
  for (const m of matches(/\bhttps?:\/\/[^\s<>"'`]+/i, text)) {
    const raw = m[0].replace(/[.,;:!?)\]]+$/, '');
    out.push({ key: `url:${canonicalUrl(raw)}`, kind: 'url', qualifier: null, start: m.index, end: m.index + raw.length });
  }
  return out;
};

export function canonicalUrl(raw: string): string {
  try {
    const u = new URL(raw);
    const path = u.pathname.replace(/\/+$/, '');
    return `${u.host.toLowerCase()}${path}${u.search}`;
  } catch {
    return raw.toLowerCase();
  }
}

const extractEmail: Extractor = (text) => {
  const out: Candidate[] = [];
  for (const m of matches(/\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b/, text)) {
    out.push({ key: `email:${m[0].toLowerCase()}`, kind: 'email', qualifier: null, start: m.index, end: m.index + m[0].length });
  }
  return out;
};

const MONTHS: Record<string, number> = {
  jan: 1, january: 1, feb: 2, february: 2, mar: 3, march: 3, apr: 4, april: 4, may: 5, jun: 6, june: 6,
  jul: 7, july: 7, aug: 8, august: 8, sep: 9, sept: 9, september: 9, oct: 10, october: 10, nov: 11,
  november: 11, dec: 12, december: 12,
};
const MONTH_ALT = Object.keys(MONTHS).sort((a, b) => b.length - a.length).join('|');
const pad2 = (n: number): string => String(n).padStart(2, '0');

function dateKey(y: number | null, mo: number, d: number | null): string | null {
  if (mo < 1 || mo > 12) return null;
  if (d !== null && (d < 1 || d > 31)) return null;
  if (y !== null && (y < 1900 || y > 2200)) return null;
  const ys = y === null ? '-' : String(y);
  return d === null ? `date:${ys}-${pad2(mo)}` : `date:${ys}-${pad2(mo)}-${pad2(d)}`;
}

const extractDate: Extractor = (text, opts) => {
  const out: Candidate[] = [];
  const push = (key: string | null, m: RegExpExecArray): void => {
    if (key) out.push({ key, kind: 'date', qualifier: null, start: m.index, end: m.index + m[0].length });
  };
  for (const m of matches(/\b(\d{4})-(\d{2})-(\d{2})\b/, text)) push(dateKey(+m[1]!, +m[2]!, +m[3]!), m);
  for (const m of matches(new RegExp(`\\b(\\d{1,2})(?:st|nd|rd|th)?(?: of)? (${MONTH_ALT})\\.?(?:,? (\\d{4}))?\\b`, 'i'), text)) {
    push(dateKey(m[3] ? +m[3] : null, MONTHS[m[2]!.toLowerCase()] ?? 0, +m[1]!), m);
  }
  for (const m of matches(new RegExp(`\\b(${MONTH_ALT})\\.? (\\d{1,2})(?:st|nd|rd|th)?(?:,? (\\d{4}))?\\b(?!:)`, 'i'), text)) {
    push(dateKey(m[3] ? +m[3] : null, MONTHS[m[1]!.toLowerCase()] ?? 0, +m[2]!), m);
  }
  for (const m of matches(new RegExp(`\\b(${MONTH_ALT}) (\\d{4})\\b`, 'i'), text)) {
    push(dateKey(+m[2]!, MONTHS[m[1]!.toLowerCase()] ?? 0, null), m);
  }
  for (const m of matches(/\b(\d{1,2})\/(\d{1,2})\/(\d{4})\b/, text)) {
    const a = +m[1]!;
    const b = +m[2]!;
    const dmy = a > 12 || (opts.dateOrder === 'DMY' && b <= 12);
    push(dmy ? dateKey(+m[3]!, b, a) : dateKey(+m[3]!, a, b), m);
  }
  return out;
};

const extractVersion: Extractor = (text) => {
  const out: Candidate[] = [];
  for (const m of matches(/\b(?:v|version\s)(\d+(?:\.\d+){0,3})\b|\b(\d+\.\d+\.\d+(?:\.\d+)?)\b/i, text)) {
    const v = m[1] ?? m[2] ?? '';
    out.push({ key: `ver:${v}`, kind: 'version', qualifier: null, start: m.index, end: m.index + m[0].length });
  }
  return out;
};

const extractPhone: Extractor = (text) => {
  const out: Candidate[] = [];
  for (const m of matches(/(?:\+\d[\d\s().-]{6,}\d|\(\d{2,4}\)\s?\d[\d\s.-]{5,}\d|\b\d{3}[-.\s]\d{3}[-.\s]\d{4}\b)/, text)) {
    const digits = m[0].replace(/[^\d]/g, '');
    if (digits.length < 7 || digits.length > 15) continue;
    const plus = m[0].trim().startsWith('+') ? '+' : '';
    out.push({ key: `phone:${plus}${digits}`, kind: 'phone', qualifier: null, start: m.index, end: m.index + m[0].length });
  }
  return out;
};

const CURRENCY_SYMBOLS: Record<string, string> = {
  'us$': 'USD', 'a$': 'AUD', 'c$': 'CAD', '€': 'EUR', '£': 'GBP', '¥': 'JPY', '₹': 'INR',
};
const CURRENCY_WORDS: Record<string, string> = {
  dollar: '$', dollars: '$', euro: 'EUR', euros: 'EUR', pound: 'GBP', pounds: 'GBP', rupees: 'INR',
};
const ISO_CCY = 'USD|EUR|GBP|AUD|CAD|NZD|INR|JPY|CHF|SGD';

function currencyOf(sym: string, opts: Required<ValueOptions>): string {
  const s = sym.toLowerCase();
  if (s === '$') return opts.dollarCurrency;
  if (CURRENCY_SYMBOLS[s]) return CURRENCY_SYMBOLS[s];
  const w = CURRENCY_WORDS[s];
  if (w) return w === '$' ? opts.dollarCurrency : w;
  return sym.toUpperCase();
}

function scaled(numRaw: string, suffix: string | undefined): number | null {
  const n = parseNumber(numRaw);
  if (n === null) return null;
  const s = (suffix ?? '').toLowerCase();
  return s === 'k' ? n * 1000 : s === 'm' ? n * 1_000_000 : n;
}

const extractMoney: Extractor = (text, opts) => {
  const out: Candidate[] = [];
  const pre = new RegExp(
    `${QUAL_PREFIX}(?<sym>US\\$|A\\$|C\\$|\\$|€|£|¥|₹|(?:${ISO_CCY})\\s?)(?<num>${DIGIT_NUM})(?<sc>[kKmM]\\b)?${QUAL_SUFFIX}`,
  );
  const post = new RegExp(
    `${QUAL_PREFIX}\\b(?<num>${NUM})(?<sc>[kKmM]\\b)?\\s?(?<sym>${ISO_CCY}|dollars?|euros?|pounds?|rupees)\\b${QUAL_SUFFIX}`,
    'i',
  );
  for (const re of [pre, post]) {
    for (const m of matches(re, text)) {
      const g = m.groups ?? {};
      const n = scaled(g['num'] ?? '', g['sc']);
      if (n === null) continue;
      const ccy = currencyOf((g['sym'] ?? '').trim(), opts);
      out.push({ key: `money:${ccy}:${n.toFixed(2)}`, kind: 'money', qualifier: qualifierOf(g['qual'] ?? g['tilde'], g['qualsuf']), ...span(m) });
    }
  }
  return out;
};

const extractPercent: Extractor = (text) => {
  const out: Candidate[] = [];
  const re = new RegExp(`${QUAL_PREFIX}\\b(?<num>${NUM})\\s?(?:%|percent\\b|per cent\\b|pct\\b)${QUAL_SUFFIX}`, 'i');
  for (const m of matches(re, text)) {
    const g = m.groups ?? {};
    const n = parseNumber(g['num'] ?? '');
    if (n === null) continue;
    out.push({ key: `pct:${fmt(n)}`, kind: 'percent', qualifier: qualifierOf(g['qual'] ?? g['tilde'], g['qualsuf']), ...span(m) });
  }
  return out;
};

const DUR_UNIT = '(?<unit>minutes?|mins?|hours?|hrs?|days?|weeks?|wks?|months?|mos?|years?|yrs?)';

function durationKey(n: number, unitRaw: string, kind: string | undefined): string | null {
  const u = unitRaw.toLowerCase().replace(/s$/, '');
  const business = /^(business|working)$/i.test(kind ?? '');
  if (u.startsWith('min')) return `PT${fmt(n)}M`;
  if (u.startsWith('h')) return Number.isInteger(n) ? `PT${n}H` : `PT${fmt(n * 60)}M`;
  if (u === 'day') {
    if (business) return `P${fmt(n)}BD`;
    return Number.isInteger(n) ? `P${n}D` : `PT${fmt(n * 24)}H`;
  }
  if (u.startsWith('w')) return business ? `P${fmt(n * 5)}BD` : `P${fmt(n * 7)}D`;
  if (u.startsWith('mo')) return `P${fmt(n)}M`;
  if (u.startsWith('y')) return `P${fmt(n)}Y`;
  return null;
}

const extractDuration: Extractor = (text) => {
  const out: Candidate[] = [];
  const dayKind = '(?:[- ](?<dk>business|working|calendar))?';
  const range = new RegExp(
    `${QUAL_PREFIX}(?:between )?\\b(?<a>${NUM})\\s?(?:-|to|and)\\s?(?<b>${NUM})${dayKind}[- ]${DUR_UNIT}\\b`,
    'i',
  );
  for (const m of matches(range, text)) {
    const g = m.groups ?? {};
    const a = parseNumber(g['a'] ?? '');
    const b = parseNumber(g['b'] ?? '');
    if (a === null || b === null || a >= b) continue;
    const ka = durationKey(a, g['unit'] ?? '', g['dk']);
    const kb = durationKey(b, g['unit'] ?? '', g['dk']);
    if (!ka || !kb) continue;
    out.push({ key: `dur:${ka}..${kb}`, kind: 'duration', qualifier: qualifierOf(g['qual'] ?? g['tilde'], undefined), ...span(m) });
  }
  const single = new RegExp(`${QUAL_PREFIX}\\b(?<num>${NUM}|an?)${dayKind}[- ]${DUR_UNIT}\\b${QUAL_SUFFIX}`, 'i');
  for (const m of matches(single, text)) {
    const g = m.groups ?? {};
    const n = parseNumber(g['num'] ?? '');
    if (n === null) continue;
    const k = durationKey(n, g['unit'] ?? '', g['dk']);
    if (!k) continue;
    out.push({ key: `dur:${k}`, kind: 'duration', qualifier: qualifierOf(g['qual'] ?? g['tilde'], g['qualsuf']), ...span(m) });
  }
  return out;
};

const SIZE_MB: Record<string, number> = { kb: 0.001, mb: 1, gb: 1000, tb: 1_000_000, pb: 1_000_000_000 };

const extractSize: Extractor = (text) => {
  const out: Candidate[] = [];
  const re = new RegExp(
    `${QUAL_PREFIX}\\b(?<num>${NUM})\\s?(?<u>KB|MB|GB|TB|PB|kilobytes?|megabytes?|gigabytes?|terabytes?|petabytes?)\\b${QUAL_SUFFIX}`,
    'i',
  );
  for (const m of matches(re, text)) {
    const g = m.groups ?? {};
    const n = parseNumber(g['num'] ?? '');
    const u = (g['u'] ?? '').toLowerCase();
    const factor = SIZE_MB[u.length === 2 ? u : `${u[0]}b`];
    if (n === null || factor === undefined) continue;
    out.push({ key: `size:MB:${fmt(n * factor)}`, kind: 'size', qualifier: qualifierOf(g['qual'] ?? g['tilde'], g['qualsuf']), ...span(m) });
  }
  return out;
};

const extractTime: Extractor = (text) => {
  const out: Candidate[] = [];
  for (const m of matches(/\b(\d{1,2})(?::(\d{2}))?\s?(am|pm|a\.m\.|p\.m\.)(?![a-z])/i, text)) {
    let h = +m[1]!;
    const min = m[2] ? +m[2] : 0;
    if (h < 1 || h > 12 || min > 59) continue;
    const pm = m[3]!.toLowerCase().startsWith('p');
    if (pm && h !== 12) h += 12;
    if (!pm && h === 12) h = 0;
    out.push({ key: `time:${pad2(h)}:${pad2(min)}`, kind: 'time', qualifier: null, start: m.index, end: m.index + m[0].length });
  }
  for (const m of matches(/\b([01]?\d|2[0-3]):([0-5]\d)\b/, text)) {
    out.push({ key: `time:${pad2(+m[1]!)}:${m[2]}`, kind: 'time', qualifier: null, start: m.index, end: m.index + m[0].length });
  }
  for (const m of matches(/\b(noon|midday|midnight)\b/i, text)) {
    const k = m[1]!.toLowerCase() === 'midnight' ? '00:00' : '12:00';
    out.push({ key: `time:${k}`, kind: 'time', qualifier: null, start: m.index, end: m.index + m[0].length });
  }
  return out;
};

const DAY_NAMES: Array<[string, string]> = [
  ['monday', 'MON'], ['tuesday', 'TUE'], ['wednesday', 'WED'], ['thursday', 'THU'], ['friday', 'FRI'],
  ['saturday', 'SAT'], ['sunday', 'SUN'],
];
const DAY_ABBR: Record<string, string> = {
  mon: 'MON', tue: 'TUE', tues: 'TUE', wed: 'WED', thu: 'THU', thur: 'THU', thurs: 'THU', fri: 'FRI', sat: 'SAT', sun: 'SUN',
};

function dayCode(raw: string): string | null {
  const s = raw.toLowerCase().replace(/\.$/, '');
  for (const [name, code] of DAY_NAMES) if (s === name || s === `${name}s`) return code;
  return DAY_ABBR[s] ?? null;
}

const extractDays: Extractor = (text) => {
  const out: Candidate[] = [];
  const full = '(?:monday|tuesday|wednesday|thursday|friday|saturday|sunday)s?';
  const abbr = '(?:mon|tues?|wed|thu(?:rs?)?|fri|sat|sun)\\.?';
  for (const m of matches(/\b24\/7\b|\b24x7\b|\b7 days a week\b/i, text)) {
    out.push({ key: 'days:24x7', kind: 'days', qualifier: null, start: m.index, end: m.index + m[0].length });
  }
  const range = new RegExp(`\\b(${full}|${abbr})\\s?(?:-|to|through|thru)\\s?(${full}|${abbr})(?![a-z])`, 'i');
  for (const m of matches(range, text)) {
    const a = dayCode(m[1]!);
    const b = dayCode(m[2]!);
    if (!a || !b) continue;
    out.push({ key: `days:${a}-${b}`, kind: 'days', qualifier: null, start: m.index, end: m.index + m[0].length });
  }
  for (const m of matches(/\b(weekdays|weekends)\b/i, text)) {
    const key = m[1]!.toLowerCase() === 'weekdays' ? 'days:MON-FRI' : 'days:SAT-SUN';
    out.push({ key, kind: 'days', qualifier: null, start: m.index, end: m.index + m[0].length });
  }
  for (const m of matches(new RegExp(`\\b(${full})\\b`, 'i'), text)) {
    const c = dayCode(m[1]!);
    if (c) out.push({ key: `days:${c}`, kind: 'days', qualifier: null, start: m.index, end: m.index + m[0].length });
  }
  return out;
};

const ADJECTIVES = new Set([
  'active', 'concurrent', 'free', 'additional', 'extra', 'new', 'paid', 'total', 'unique', 'named', 'licensed',
  'full', 'internal', 'external', 'simultaneous', 'separate', 'different', 'custom', 'private', 'public',
  'monthly', 'daily', 'weekly', 'annual', 'yearly', 'more', 'fewer',
]);
const NON_UNIT_NOUNS = new Set([
  'am', 'pm', 'and', 'or', 'to', 'of', 'in', 'on', 'at', 'by', 'for', 'per', 'the', 'a', 'an', 'is', 'are', 'was',
  'were', 'be', 'with', 'from', 'percent', 'times', 'x', 'th', 'st', 'nd', 'rd', 'hundred', 'thousand', 'million',
]);

export function singular(noun: string): string {
  const w = noun.toLowerCase();
  if (w.length <= 3) return w;
  if (w.endsWith('ies')) return w.slice(0, -3) + 'y';
  if (/(ches|shes|sses|xes|zes)$/.test(w)) return w.slice(0, -2);
  if (w.endsWith('s') && !w.endsWith('ss') && !w.endsWith('us') && !w.endsWith('is')) return w.slice(0, -1);
  return w;
}

const extractQuantity: Extractor = (text) => {
  const out: Candidate[] = [];
  const re = new RegExp(
    `${QUAL_PREFIX}\\b(?<num>${DIGIT_NUM}|${WORD_NUM})(?<sc>[kK]\\b)?\\s(?<w1>[A-Za-z][A-Za-z-]*)(?:\\s(?!or (?:more|less|fewer)\\b)(?<w2>[A-Za-z][A-Za-z-]*))?${QUAL_SUFFIX}`,
    'i',
  );
  for (const m of matches(re, text)) {
    const g = m.groups ?? {};
    const n = scaled(g['num'] ?? '', g['sc']);
    if (n === null) continue;
    const w1 = (g['w1'] ?? '').toLowerCase();
    const w2 = (g['w2'] ?? '').toLowerCase();
    let noun = w1;
    let usedTwo = false;
    if (ADJECTIVES.has(w1) && w2 && !NON_UNIT_NOUNS.has(w2)) {
      noun = w2;
      usedTwo = true;
    }
    if (NON_UNIT_NOUNS.has(noun) || noun.length < 2) continue;
    // Drop w2 from the span when it is not part of the value.
    const whole = m[0];
    let end = m.index + whole.length;
    if (!usedTwo && g['w2']) {
      const idx = whole.lastIndexOf(g['w2']);
      end = m.index + idx - 1;
      if (g['qualsuf']) end = m.index + idx - 1; // a suffix qualifier after w2 cannot belong to w1
    }
    const lead = whole.length - whole.trimStart().length;
    const suffixQual = usedTwo || !g['w2'] ? g['qualsuf'] : undefined;
    out.push({
      key: `qty:${singular(noun)}:${fmt(n)}`,
      kind: 'quantity',
      qualifier: qualifierOf(g['qual'] ?? g['tilde'], suffixQual),
      start: m.index + lead,
      end,
    });
  }
  // Table-cell form produced by the ADF normaliser: "Users: 5" at a cell boundary.
  for (const m of matches(new RegExp(`\\b(?<label>[A-Za-z][A-Za-z ]{1,30}?):\\s(?<num>${DIGIT_NUM})(?=\\s*(?:\\||$))`), text)) {
    const g = m.groups ?? {};
    const n = parseNumber(g['num'] ?? '');
    const words = (g['label'] ?? '').trim().toLowerCase().split(/\s+/);
    const noun = words[words.length - 1] ?? '';
    if (n === null || !noun || NON_UNIT_NOUNS.has(noun)) continue;
    const numStart = m.index + m[0].lastIndexOf(g['num'] ?? '');
    out.push({ key: `qty:${singular(noun)}:${fmt(n)}`, kind: 'quantity', qualifier: null, start: numStart, end: m.index + m[0].length });
  }
  return out;
};

function extractTier(text: string, opts: Required<ValueOptions>): Candidate[] {
  const out: Candidate[] = [];
  if (opts.tierVocabulary.length === 0) return out;
  const alt = [...opts.tierVocabulary].sort((a, b) => b.length - a.length).map(escapeRe).join('|');
  const suffix = '(?:\\s(?:plan|tier|edition|subscription|licen[cs]e))';
  // Lowercase use ("the free plan") counts only with a suffix noun; capitalised names count alone.
  const withSuffix = new RegExp(`\\b(${alt})${suffix}\\b`, 'i');
  const capitalised = new RegExp(`\\b(${alt})\\b`);
  for (const re of [withSuffix, capitalised]) {
    for (const m of matches(re, text)) {
      const name = m[1]!;
      if (re === capitalised && name[0] !== name[0]!.toUpperCase()) continue;
      if (re === capitalised && isSentenceStartAdjective(text, m.index, name)) continue;
      out.push({ key: `tier:${name.toLowerCase()}`, kind: 'tier', qualifier: null, start: m.index, end: m.index + m[0].length });
    }
  }
  return out;
}

/** "Free returns are..." at the start of a sentence is an adjective, not the Free plan. */
function isSentenceStartAdjective(text: string, idx: number, name: string): boolean {
  const before = text.slice(0, idx).trimEnd();
  const atStart = before === '' || /[.!?|]$/.test(before);
  return atStart && /^(free|basic|standard|business|pro)$/i.test(name) && !/^(plan|tier)/i.test(text.slice(idx + name.length + 1));
}

function escapeRe(s: string): string {
  return s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

const EXTRACTORS: Extractor[] = [
  extractUrl,
  extractEmail,
  extractDate,
  extractVersion,
  extractPhone,
  extractMoney,
  extractPercent,
  extractDuration,
  extractSize,
  extractTime,
  extractDays,
  extractTier,
  extractQuantity,
];

/**
 * Extract canonical value tokens from text. Overlaps are resolved in extractor order (more
 * specific first), then by earliest start and longest span.
 */
export function extractValues(text: string, options: ValueOptions = {}): ValueToken[] {
  const opts: Required<ValueOptions> = {
    tierVocabulary: options.tierVocabulary ?? DEFAULT_TIERS,
    dollarCurrency: options.dollarCurrency ?? 'USD',
    dateOrder: options.dateOrder ?? 'MDY',
  };
  const taken: Array<[number, number]> = [];
  const out: ValueToken[] = [];
  for (const ex of EXTRACTORS) {
    const cands = ex(text, opts).sort((a, b) => a.start - b.start || b.end - a.end);
    for (const c of cands) {
      if (c.end <= c.start) continue;
      if (taken.some(([s, e]) => c.start < e && s < c.end)) continue;
      taken.push([c.start, c.end]);
      out.push({ ...c, raw: text.slice(c.start, c.end) });
    }
  }
  return out.sort((a, b) => a.start - b.start);
}

/** Human-readable rendering of a base key, used in UI and deterministic drafts. */
export function describeKey(key: string): string {
  const [prefix, ...rest] = key.split(':');
  const payload = rest.join(':');
  switch (prefix) {
    case 'dur':
      return payload.split('..').map(describeIso).join(' to ');
    case 'money': {
      const [ccy, amt] = payload.split(':');
      const n = Number(amt);
      const s = Number.isInteger(n) ? String(n) : n.toFixed(2);
      return ccy === 'USD' ? `$${s}` : `${s} ${ccy}`;
    }
    case 'pct':
      return `${payload}%`;
    case 'qty': {
      const [unit, n] = payload.split(':');
      return `${n} ${n === '1' ? unit : pluralise(unit ?? '')}`;
    }
    case 'size': {
      const mb = Number(payload.split(':')[1]);
      return mb >= 1000 ? `${fmt(mb / 1000)} GB` : `${fmt(mb)} MB`;
    }
    case 'tier':
      return `${payload.charAt(0).toUpperCase()}${payload.slice(1)}`;
    case 'time':
      return payload;
    case 'days':
      return payload === '24x7' ? '24/7' : payload.split('-').map(titleDay).join(' to ');
    case 'ver':
      return `v${payload}`;
    default:
      return payload;
  }
}

function titleDay(code: string): string {
  return DAY_NAMES.find(([, c]) => c === code)?.[0].replace(/^./, (c) => c.toUpperCase()) ?? code;
}

function pluralise(unit: string): string {
  if (/[^aeiou]y$/.test(unit)) return unit.slice(0, -1) + 'ies';
  if (/(s|x|z|ch|sh)$/.test(unit)) return unit + 'es';
  return unit + 's';
}

function describeIso(iso: string): string {
  const m = /^P(?:T)?([\d.]+)(BD|D|M|Y|H)$/.exec(iso);
  if (!m) return iso;
  const n = Number(m[1]);
  const isTime = iso.startsWith('PT');
  const unit =
    m[2] === 'BD' ? 'business day' : m[2] === 'D' ? 'day' : m[2] === 'Y' ? 'year' : m[2] === 'H' ? 'hour' : isTime ? 'minute' : 'month';
  return `${fmt(n)} ${unit}${n === 1 ? '' : 's'}`;
}
