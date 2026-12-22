/**
 * LLM contracts. The engine never calls a model itself: callers inject an `LlmClient`
 * (Forge LLMs in production, a stub in tests). Every call returns strict JSON validated with
 * zod, retries once, and reports failure so the caller falls back to rules.
 */
import { z } from 'zod';
import type { SentenceChange } from './diff.js';
import { hash } from './text.js';

export interface LlmRequest {
  system: string;
  user: string;
  maxTokens?: number;
}

export interface LlmClient {
  complete(req: LlmRequest): Promise<string>;
}

export type LlmOutcome<T> = { ok: true; value: T; attempts: number } | { ok: false; error: string; attempts: number };

/** Pull the first JSON object out of a model reply (tolerates code fences and prose around it). */
export function extractJson(reply: string): unknown {
  const fenced = /```(?:json)?\s*([\s\S]*?)```/i.exec(reply);
  const src = fenced ? fenced[1]! : reply;
  const start = src.indexOf('{');
  if (start < 0) throw new Error('no JSON object in reply');
  let depth = 0;
  let inStr = false;
  for (let i = start; i < src.length; i++) {
    const ch = src[i];
    if (inStr) {
      if (ch === '\\') i++;
      else if (ch === '"') inStr = false;
      continue;
    }
    if (ch === '"') inStr = true;
    else if (ch === '{') depth++;
    else if (ch === '}' && --depth === 0) return JSON.parse(src.slice(start, i + 1));
  }
  throw new Error('unterminated JSON object in reply');
}

export async function llmJson<T>(client: LlmClient, req: LlmRequest, schema: z.ZodType<T>, retries = 1): Promise<LlmOutcome<T>> {
  let lastError = 'not attempted';
  let user = req.user;
  for (let attempt = 1; attempt <= retries + 1; attempt++) {
    try {
      const reply = await client.complete({ ...req, user });
      const parsed = schema.safeParse(extractJson(reply));
      if (parsed.success) return { ok: true, value: parsed.data, attempts: attempt };
      lastError = parsed.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    } catch (e) {
      lastError = e instanceof Error ? e.message : String(e);
    }
    user = `${req.user}\n\nYour previous reply was rejected (${lastError}). Reply with only the JSON object.`;
  }
  return { ok: false, error: lastError, attempts: retries + 1 };
}

// ---------------------------------------------------------------------------------------------
// Claim pairing for changes the rules could not explain.

export const ClaimJudgement = z.object({
  isFactualChange: z.boolean(),
  subject: z.string().max(120),
  attribute: z.string().max(60),
  oldClaim: z.string().max(300),
  newClaim: z.string().max(300),
  confidence: z.number().min(0).max(1),
});
export type ClaimJudgement = z.infer<typeof ClaimJudgement>;

const SYSTEM = 'You analyse edits to customer-facing support articles. You reply with one JSON object and nothing else. You never invent facts that are not in the input.';

export function claimPrompt(change: SentenceChange): LlmRequest {
  const ctx = (change.oldBlock ?? change.newBlock)?.context.join(' > ') ?? '';
  return {
    system: SYSTEM,
    maxTokens: 300,
    user: [
      'An article sentence was edited. Decide whether the edit changes a fact a support agent could have told a customer (a policy, limit, availability, eligibility, price, contact or procedure), as opposed to wording, tone or formatting.',
      `Section: ${ctx || '(none)'}`,
      `Before: ${change.oldSentence ?? '(none)'}`,
      `After: ${change.newSentence ?? '(removed)'}`,
      'Reply as JSON: {"isFactualChange": boolean, "subject": "what the fact is about, 2-6 words", "attribute": "which property changed, 1-3 words", "oldClaim": "the old fact as a short statement", "newClaim": "the new fact as a short statement", "confidence": 0..1}',
    ].join('\n'),
  };
}

export function claimCacheKey(change: SentenceChange): string {
  return hash(`${change.oldSentence ?? ''}\u0000${change.newSentence ?? ''}`);
}

// ---------------------------------------------------------------------------------------------
// One-line rationale for the classification suggestion.

export const Rationale = z.object({ reason: z.string().min(10).max(200) });

export function rationalePrompt(input: { oldSentence: string; newSentence: string | null; suggestion: string; signals: readonly string[] }): LlmRequest {
  return {
    system: SYSTEM,
    maxTokens: 120,
    user: [
      'Write one plain sentence (under 25 words, no exclamation marks) telling an article editor why this edit looks like the given classification. Use only the signals listed.',
      `Before: ${input.oldSentence}`,
      `After: ${input.newSentence ?? '(removed)'}`,
      `Suggested classification: ${input.suggestion}`,
      `Signals: ${input.signals.join(', ') || 'none'}`,
      'Reply as JSON: {"reason": "..."}',
    ].join('\n'),
  };
}

// ---------------------------------------------------------------------------------------------
// Correction drafts.

export const DraftReply = z.object({ draft: z.string().min(20).max(1500) });

export function draftPrompt(f: {
  customerName: string | null;
  subject: string;
  attribute: string;
  oldText: string | null;
  newText: string | null;
  pageTitle: string;
  pageUrl: string;
  tone: string;
}): LlmRequest {
  return {
    system: SYSTEM,
    maxTokens: 400,
    user: [
      'Write a short public reply from a support agent correcting information given earlier on this request.',
      'Some agents only linked the article, so say that our earlier answer relied on the article and what the article wrongly said; do not claim that we stated the value ourselves.',
      'Rules: say what the article said, say what is correct, include the article link exactly as given, apologise once, no other numbers or dates, no emoji, no exclamation marks, no sign-off name.',
      `Tone: ${f.tone}`,
      `Customer first name: ${f.customerName ?? '(unknown, greet without a name)'}`,
      `Topic: ${f.subject} (${f.attribute})`,
      `What the article wrongly said: ${f.oldText ?? '(see article history)'}`,
      `What is correct: ${f.newText ?? '(see corrected article)'}`,
      `Article: ${f.pageTitle} ${f.pageUrl}`,
      'Reply as JSON: {"draft": "..."}',
    ].join('\n'),
  };
}
