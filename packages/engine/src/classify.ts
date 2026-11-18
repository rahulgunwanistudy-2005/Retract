/**
 * Correction-vs-change suggestion. Heuristic only; the editor's choice is the one that counts.
 * The LLM may rewrite `reason` into a friendlier sentence, never the suggestion itself.
 */
import type { BlameResult } from './blame.js';

export type Suggestion = 'correction' | 'change' | 'unsure';

export interface ClassifyInput {
  versionMessage: string | null;
  oldValueKey: string | null;
  newValueKey: string | null;
  newSentence: string | null;
  blame: BlameResult | null;
  /** When the edit happened (ISO). */
  editedAt: string;
}

export type Signal =
  | 'message_says_fix'
  | 'message_says_change'
  | 'reverts_to_earlier_value'
  | 'wrong_value_recent'
  | 'wrong_value_long_standing'
  | 'new_text_says_effective_date';

export interface ClassifyResult {
  suggestion: Suggestion;
  signals: Signal[];
  reason: string;
}

const FIX_WORDS = /\b(fix(?:ed|es)?|correct(?:ed|ion|s)?|wrong|typo|mistake|error|incorrect|revert(?:ed)?|oops)\b/i;
const CHANGE_WORDS = /\b(new policy|policy (?:change|update)|updated? (?:pricing|policy|plan)|effective|starting|from now on|as of|announce(?:d|ment)?|changelog|launch(?:ed)?)\b/i;
const EFFECTIVE = /\b(effective|starting|from|as of|beginning)\b[^.]{0,40}\b(\d{1,2}\s\w+|\w+\s\d{1,2}|\d{4}-\d{2}-\d{2}|today|now|next (?:week|month))/i;

const DAY = 86_400_000;

export function suggestClassification(input: ClassifyInput): ClassifyResult {
  const signals: Signal[] = [];
  let score = 0; // positive = correction
  const msg = input.versionMessage ?? '';
  if (FIX_WORDS.test(msg)) {
    signals.push('message_says_fix');
    score += 2;
  }
  if (CHANGE_WORDS.test(msg)) {
    signals.push('message_says_change');
    score -= 2;
  }
  if (input.newSentence && EFFECTIVE.test(input.newSentence)) {
    signals.push('new_text_says_effective_date');
    score -= 2;
  }
  const b = input.blame;
  if (b?.before && input.newValueKey && b.before.valueKeys.includes(input.newValueKey)) {
    signals.push('reverts_to_earlier_value');
    score += 2;
  }
  if (b) {
    const age = Date.parse(input.editedAt) - Date.parse(b.wrongSince.createdAt);
    if (age < 45 * DAY) {
      signals.push('wrong_value_recent');
      score += 1;
    } else if (age > 365 * DAY) {
      signals.push('wrong_value_long_standing');
      score -= 1;
    }
  }
  const suggestion: Suggestion = score >= 2 ? 'correction' : score <= -2 ? 'change' : 'unsure';
  return { suggestion, signals, reason: explain(suggestion, signals) };
}

const SIGNAL_TEXT: Record<Signal, string> = {
  message_says_fix: 'the version note mentions a fix',
  message_says_change: 'the version note describes a policy change',
  reverts_to_earlier_value: 'the new value is what the page said before',
  wrong_value_recent: 'the old value had only been on the page for a short time',
  wrong_value_long_standing: 'the old value stood for over a year',
  new_text_says_effective_date: 'the new text gives an effective date',
};

function explain(s: Suggestion, signals: Signal[]): string {
  if (signals.length === 0) return 'No signal either way. Decide from what you know about this edit.';
  const lead = s === 'correction' ? 'Looks like a correction' : s === 'change' ? 'Looks like a change' : 'Mixed signals';
  const parts = signals.map((x) => SIGNAL_TEXT[x]);
  const list = parts.length === 1 ? parts[0] : `${parts.slice(0, -1).join(', ')} and ${parts[parts.length - 1]}`;
  return `${lead}: ${list}.`;
}
