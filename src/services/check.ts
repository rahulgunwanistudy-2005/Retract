/**
 * check-claim: does a draft reply repeat something the KB has since corrected?
 * Pure lookup against live corrections; nothing is written. Results are filtered to pages the
 * caller can view, so a restricted article never leaks through the agent.
 */
import { extractValues, subjectCoverage, termFrequencies, describeKey } from '@retract/engine';
import { listActiveCorrections } from '../db/claims';
import { getPagesByIds } from '../db/pages';
import type { ConfluenceClient } from '../platform/confluence';
import { valueOptions } from '../platform/settings';
import { settingsOf, type Deps } from './deps';
import { canViewPage } from './permissions';

export interface ClaimWarning {
  retractionId: string;
  subject: string;
  outdated: string;
  current: string | null;
  pageTitle: string;
  pageUrl: string | null;
  correctedAt: string;
  coverage: number;
}

export interface CheckResult {
  ok: boolean;
  checkedCorrections: number;
  warnings: ClaimWarning[];
}

export const CHECK_TEXT_MAX = 5000;

export async function checkClaim(d: Deps, confluence: ConfluenceClient, text: string): Promise<CheckResult> {
  const s = await settingsOf(d);
  const body = text.slice(0, CHECK_TEXT_MAX);
  const values = extractValues(body, valueOptions(s));
  const keys = new Set(values.map((v) => v.key));
  const tf = termFrequencies(body);
  const corrections = await listActiveCorrections(d.db);
  const hits = corrections
    .filter((c) => c.oldValueKey && keys.has(c.oldValueKey))
    .map((c) => ({ c, coverage: subjectCoverage(c.subjectTerms, tf) }))
    .filter((h) => h.coverage >= s.thresholds.theta1)
    .sort((a, b) => b.coverage - a.coverage)
    .slice(0, 10);
  const pages = new Map((await getPagesByIds(d.db, [...new Set(hits.map((h) => h.c.pageId))])).map((p) => [p.pageId, p]));
  const warnings: ClaimWarning[] = [];
  for (const { c, coverage } of hits) {
    if (!(await canViewPage(confluence, c.pageId))) continue;
    const page = pages.get(c.pageId);
    warnings.push({
      retractionId: c.retractionId,
      subject: c.subject,
      outdated: c.oldValueRaw ?? describeKey(c.oldValueKey!),
      current: c.newValueRaw ?? (c.newValueKey ? describeKey(c.newValueKey) : null),
      pageTitle: page?.title ?? 'Knowledge base article',
      pageUrl: page?.webUrl ?? null,
      correctedAt: c.correctedAt,
      coverage: Math.round(coverage * 100) / 100,
    });
  }
  return { ok: warnings.length === 0, checkedCorrections: corrections.length, warnings };
}
