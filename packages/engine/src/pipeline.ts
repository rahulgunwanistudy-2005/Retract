/**
 * High-level entry points used by the backend: analyse an edit, and build the retraction target
 * for a confirmed correction.
 */
import { adfToBlocks, storageToBlocks, type AdfNode, type Block } from './adf.js';
import { extractClaims, type ExtractedClaim, type ExtractionResult } from './claims.js';
import { diffBlocks, type DiffOptions, type SentenceChange } from './diff.js';
import type { RetractionTarget } from './score.js';

export type PageBody = { format: 'adf'; value: AdfNode } | { format: 'storage'; value: string; baseUrl?: string };

export function toBlocks(body: PageBody): Block[] {
  return body.format === 'adf' ? adfToBlocks(body.value) : storageToBlocks(body.value, body.baseUrl ?? '');
}

export interface EditAnalysis extends ExtractionResult {
  changes: SentenceChange[];
}

export function analyseEdit(oldBlocks: readonly Block[], newBlocks: readonly Block[], options: DiffOptions = {}): EditAnalysis {
  const changes = diffBlocks(oldBlocks, newBlocks, options);
  return { changes, ...extractClaims(changes, options.values) };
}

export function retractionTarget(
  claim: Pick<ExtractedClaim, 'oldValue' | 'newValue' | 'subjectTerms'>,
  page: RetractionTarget['page'],
  wrongSinceAt: string,
  correctedAt: string | null,
): RetractionTarget {
  return {
    page,
    oldValueKey: claim.oldValue?.key ?? null,
    newValueKey: claim.newValue?.key ?? null,
    subjectTerms: claim.subjectTerms,
    wrongSinceAt,
    correctedAt,
  };
}
