/**
 * Correction drafts. The deterministic template is always available; an LLM draft is accepted
 * only if it passes `lintDraft` (contains the new value and the page link, and no other number).
 */
import { normaliseWhitespace } from './text.js';
import { extractValues, type ValueOptions } from './values.js';

export type Tone = 'warm' | 'neutral' | 'brief';

export interface DraftFacts {
  customerName: string | null;
  subject: string;
  attribute: string;
  /** As written on the page/comment, e.g. "30 days". Null for negation claims. */
  oldText: string | null;
  newText: string | null;
  oldSentence: string;
  newSentence: string | null;
  pageTitle: string;
  pageUrl: string;
  tone: Tone;
}

export function deterministicDraft(f: DraftFacts): string {
  const hello = f.customerName ? `Hello ${f.customerName},` : 'Hello,';
  // A whole sentence reads well however the value was written; a table cell or label does not.
  const isSentence = f.newSentence !== null && /\s\S+\s\S+.*[.!?]$/.test(f.newSentence.trim());
  const now = f.newSentence && (isSentence || !f.newText) ? `The corrected article now says: "${f.newSentence}"` : `The correct information is "${f.newText}".`;
  const what =
    f.oldText && f.newText
      ? `In an earlier reply we relied on our ${f.pageTitle} article, which said "${f.oldText}" about ${f.subject || f.attribute.toLowerCase()}. That was wrong. ${now}`
      : f.newSentence
        ? `In an earlier reply we relied on our ${f.pageTitle} article, which said: "${f.oldSentence}" That was wrong. The corrected article now says: "${f.newSentence}"`
        : `In an earlier reply we relied on our ${f.pageTitle} article, which said: "${f.oldSentence}" That statement was wrong and has been removed.`;
  const link = `The corrected article is here: ${f.pageUrl}`;
  switch (f.tone) {
    case 'brief':
      return `${hello}\n\n${what}\n\n${link}`;
    case 'warm':
      return `${hello}\n\n${what}\n\n${link}\n\nWe are sorry for the confusion, and thank you for your patience. Reply here if this changes anything for you.`;
    default:
      return `${hello}\n\n${what}\n\n${link}\n\nWe apologise for the error.`;
  }
}

export interface LintInput {
  newValueKey: string | null;
  oldValueKey: string | null;
  pageUrl: string;
  /** Sentences quoted from the article may carry their own numbers. */
  allowedQuotes?: readonly string[];
  values?: ValueOptions;
}

export type LintProblem = 'missing_new_value' | 'missing_link' | 'unexpected_number' | 'unexpected_value' | 'empty' | 'too_long';

export function lintDraft(draft: string, input: LintInput): { ok: boolean; problems: LintProblem[] } {
  const problems: LintProblem[] = [];
  const text = draft.trim();
  if (!text) return { ok: false, problems: ['empty'] };
  if (text.length > 2000) problems.push('too_long');
  if (!text.includes(input.pageUrl)) problems.push('missing_link');
  let rest = text.split(input.pageUrl).join(' ');
  for (const q of input.allowedQuotes ?? []) rest = rest.split(q).join(' ');
  const vals = extractValues(rest, input.values);
  const allowed = new Set([input.newValueKey, input.oldValueKey].filter((k): k is string => k !== null));
  if (input.newValueKey && !vals.some((v) => v.key === input.newValueKey) && !(input.allowedQuotes ?? []).some((q) => extractValues(q, input.values).some((v) => v.key === input.newValueKey))) {
    problems.push('missing_new_value');
  }
  let stripped = rest;
  for (const v of [...vals].sort((a, b) => b.start - a.start)) {
    if (!allowed.has(v.key)) {
      if (!problems.includes('unexpected_value')) problems.push('unexpected_value');
      continue;
    }
    stripped = stripped.slice(0, v.start) + ' ' + stripped.slice(v.end);
  }
  if (/\d/.test(stripped) && !problems.includes('unexpected_value')) problems.push('unexpected_number');
  return { ok: problems.length === 0, problems };
}

/** Pick the LLM draft when it lints clean, otherwise the template. */
export function chooseDraft(llmDraft: string | null, facts: DraftFacts, lint: LintInput): { text: string; source: 'llm' | 'template'; problems: LintProblem[] } {
  if (llmDraft) {
    const cleaned = normaliseWhitespace(llmDraft.replace(/\n{2,}/g, ' \u0000 ')).replace(/ ?\u0000 ?/g, '\n\n');
    const r = lintDraft(cleaned, lint);
    if (r.ok) return { text: cleaned, source: 'llm', problems: [] };
    return { text: deterministicDraft(facts), source: 'template', problems: r.problems };
  }
  return { text: deterministicDraft(facts), source: 'template', problems: [] };
}
