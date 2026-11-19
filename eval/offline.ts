/**
 * Offline eval: replay the demo scenario through the engine exactly as the backend would
 * (storage bodies -> blocks -> diff -> claims -> blame -> candidate lookup -> tiers) and score
 * the tiers against the scenario labels.
 *
 *   npx tsx eval/offline.ts            # prints the report, writes eval/out/offline.json
 */
import {
  MemoryIndex,
  analyseEdit,
  blameClaim,
  indexComment,
  retractionTarget,
  storageToBlocks,
  type AdfNode,
  type ExtractedClaim,
  type MatchResult,
  type Thresholds,
  type VersionSnapshot,
} from '../packages/engine/src/index.js';
import { ARTICLES, COMMENTS, NAMES, renderComment, type Labels, type SeedArticle, type Tier } from '../seed/scenario.js';

export const SITE = 'https://demo.atlassian.net';
export const T0 = Date.parse('2026-11-01T09:00:00Z');
const HOUR = 3_600_000;
export const DAY = 24 * HOUR;

export const PAGE_IDS: Record<SeedArticle['key'], string> = { refunds: '1001', plans: '1002', sso: '1003', retention: '1004', hours: '1005', password: '1006' };

/** The edits the eval scores: what a judge would type. */
export const CORRECTIONS = [
  { label: 'refunds' as const, article: 'refunds' as const, find: '30 days', replace: '14 days' },
  { label: 'planUsers' as const, article: 'plans' as const, find: '<td><p>5</p></td><td><p>50</p>', replace: '<td><p>10</p></td><td><p>50</p>' },
];

interface Timeline {
  versions: Map<string, VersionSnapshot[]>;
  comments: Array<{ id: string; createdAt: string }>;
}

function iso(ms: number): string {
  return new Date(ms).toISOString();
}

export function urlsFor(key: SeedArticle['key']) {
  const id = PAGE_IDS[key];
  return {
    url: `${SITE}/wiki/spaces/KB/pages/${id}/${encodeURIComponent(ARTICLES.find((a) => a.key === key)!.title).replace(/%20/g, '+')}`,
    tiny: `${SITE}/wiki/x/${tinyFor(id)}`,
    help: `${SITE}/servicedesk/customer/portal/1/article/${id}`,
  };
}

export function tinyFor(id: string): string {
  // Same encoding the engine decodes; the live seeder reads the real tiny link from the API.
  let n = BigInt(id);
  const bytes: number[] = [];
  for (let i = 0; i < 9; i++) {
    bytes.push(Number(n & 255n));
    n >>= 8n;
  }
  return Buffer.from(bytes).toString('base64').replace(/A+$/, '').replace(/\//g, '-').replace(/\+/g, '_');
}

/** Lay the scenario out in time the way the seeder posts it. */
export function buildTimeline(): Timeline {
  const versions = new Map<string, VersionSnapshot[]>();
  const addVersion = (key: string, body: string, at: number): void => {
    const list = versions.get(key) ?? [];
    list.push({ version: list.length + 1, createdAt: iso(at), authorId: 'seed-editor', blocks: storageToBlocks(body, SITE) });
    versions.set(key, list);
  };
  for (const a of ARTICLES) addVersion(a.key, a.versions[0]!, T0);
  let t = T0 + HOUR;
  const comments: Timeline['comments'] = [];
  for (const c of COMMENTS.filter((x) => x.phase === 'before')) {
    comments.push({ id: c.id, createdAt: iso(t) });
    t += 10 * 60_000;
  }
  t = T0 + DAY;
  for (const a of ARTICLES) for (const body of a.versions.slice(1)) addVersion(a.key, body, (t += HOUR));
  t += HOUR;
  for (const c of COMMENTS.filter((x) => x.phase === 'wrong')) {
    comments.push({ id: c.id, createdAt: iso(t) });
    t += 3 * HOUR;
  }
  return { versions, comments };
}

export function buildIndex(timeline: Timeline): MemoryIndex {
  const index = new MemoryIndex();
  const at = new Map(timeline.comments.map((c) => [c.id, c.createdAt]));
  COMMENTS.forEach((c, i) => {
    const body = renderComment(c.body, { refunds: urlsFor('refunds'), plans: urlsFor('plans'), name: NAMES[i % NAMES.length]! }) as AdfNode;
    const ix = indexComment(body);
    index.add({
      commentId: c.id,
      issueKey: `DEMO-${i + 1}`,
      createdAt: at.get(c.id)!,
      authorKind: c.author,
      isPublic: c.public,
      text: ix.text,
      links: ix.links,
      values: ix.values,
      terms: ix.terms,
      termCount: ix.termCount,
    });
  });
  return index;
}

export interface TierMetrics {
  predicted: number;
  labelled: number;
  correct: number;
  precision: number;
  recall: number;
}

export interface CorrectionReport {
  label: keyof Labels;
  claim: { oldValue: string | null; newValue: string | null; subject: string };
  wrongSinceVersion: number;
  tiers: Record<Tier, TierMetrics>;
  /** Comments predicted in some tier whose label is null (false alarms). */
  falseAlarms: string[];
  /** Comments labelled in some tier that were not predicted at all. */
  missed: string[];
  rows: Array<{ id: string; label: Tier | null; predicted: Tier | null; reasons: string[]; note: string }>;
  candidateCount: number;
}

export interface EvalReport {
  generatedAt: string;
  thresholds: Thresholds | 'default';
  corrections: CorrectionReport[];
  targets: { exactPrecision: boolean; probablePrecision: boolean; probableRecall: boolean };
}

export async function runEval(thresholds?: Thresholds): Promise<EvalReport> {
  const timeline = buildTimeline();
  const index = buildIndex(timeline);
  const correctionAt = T0 + 20 * DAY;
  const corrections: CorrectionReport[] = [];
  for (const corr of CORRECTIONS) {
    const history = timeline.versions.get(corr.article)!;
    const latest = history[history.length - 1]!;
    const article = ARTICLES.find((a) => a.key === corr.article)!;
    const body = article.versions[article.versions.length - 1]!;
    if (!body.includes(corr.find)) throw new Error(`correction text not found in ${corr.article}`);
    const fixed: VersionSnapshot = { version: latest.version + 1, createdAt: iso(correctionAt), authorId: 'judge', blocks: storageToBlocks(body.replace(corr.find, corr.replace), SITE) };
    const analysis = analyseEdit(latest.blocks, fixed.blocks);
    if (analysis.claims.length !== 1) throw new Error(`expected one claim for ${corr.label}, got ${analysis.claims.length}`);
    const claim = analysis.claims[0] as ExtractedClaim;
    const blame = await blameClaim(
      { oldValueKey: claim.oldValue?.key ?? null, oldSentence: claim.oldSentence, subjectTerms: claim.subjectTerms },
      latest.version,
      async (v) => history[v - 1] ?? null,
    );
    if (!blame) throw new Error(`blame failed for ${corr.label}`);
    const target = retractionTarget(claim, { pageId: PAGE_IDS[corr.article], spaceKey: 'KB', title: article.title }, blame.wrongSince.createdAt, fixed.createdAt);
    const result = index.match(target, thresholds ? { thresholds } : {});
    corrections.push(score(corr.label, claim, blame.wrongSince.version, result));
  }
  const refunds = corrections.find((c) => c.label === 'refunds')!;
  const all = (t: Tier) => corrections.reduce((acc, c) => ({ predicted: acc.predicted + c.tiers[t].predicted, correct: acc.correct + c.tiers[t].correct, labelled: acc.labelled + c.tiers[t].labelled }), { predicted: 0, correct: 0, labelled: 0 });
  const ex = all('exact');
  const pr = all('probable');
  return {
    generatedAt: new Date().toISOString(),
    thresholds: thresholds ?? 'default',
    corrections,
    targets: {
      exactPrecision: ex.predicted === ex.correct,
      probablePrecision: pr.predicted === 0 || pr.correct / pr.predicted >= 0.9,
      probableRecall: pr.labelled === 0 || pr.correct / pr.labelled >= 0.85,
    },
    ...(refunds ? {} : {}),
  };
}

function score(label: keyof Labels, claim: ExtractedClaim, wrongSinceVersion: number, result: MatchResult): CorrectionReport {
  const predicted = new Map<string, { tier: Tier; reasons: string[] }>();
  for (const e of result.exposures) predicted.set(e.commentId, { tier: e.tier, reasons: e.reasons });
  const excludedReasons = new Map(result.excluded.map((e) => [e.commentId, e.reasons]));
  const tiers = {} as Record<Tier, TierMetrics>;
  for (const t of ['exact', 'probable', 'possible'] as Tier[]) {
    const pred = COMMENTS.filter((c) => predicted.get(c.id)?.tier === t);
    const lab = COMMENTS.filter((c) => c.labels[label] === t);
    const correct = pred.filter((c) => c.labels[label] === t).length;
    tiers[t] = {
      predicted: pred.length,
      labelled: lab.length,
      correct,
      precision: pred.length ? correct / pred.length : 1,
      recall: lab.length ? correct / lab.length : 1,
    };
  }
  return {
    label,
    claim: { oldValue: claim.oldValue?.key ?? null, newValue: claim.newValue?.key ?? null, subject: claim.subject },
    wrongSinceVersion,
    tiers,
    falseAlarms: COMMENTS.filter((c) => predicted.has(c.id) && c.labels[label] === null).map((c) => c.id),
    missed: COMMENTS.filter((c) => c.labels[label] !== null && !predicted.has(c.id)).map((c) => c.id),
    rows: COMMENTS.map((c) => ({
      id: c.id,
      label: c.labels[label],
      predicted: predicted.get(c.id)?.tier ?? null,
      reasons: predicted.get(c.id)?.reasons ?? excludedReasons.get(c.id) ?? ['not_a_candidate'],
      note: c.note,
    })),
    candidateCount: result.candidateCount,
  };
}

export function formatReport(r: EvalReport): string {
  const pct = (x: number): string => `${(x * 100).toFixed(1)}%`;
  const lines: string[] = [];
  for (const c of r.corrections) {
    lines.push(`\n## ${c.label}: ${c.claim.oldValue} -> ${c.claim.newValue} (subject "${c.claim.subject}", wrong since v${c.wrongSinceVersion})`);
    lines.push('| Tier | Predicted | Labelled | Correct | Precision | Recall |', '|---|---|---|---|---|---|');
    for (const [t, m] of Object.entries(c.tiers)) lines.push(`| ${t} | ${m.predicted} | ${m.labelled} | ${m.correct} | ${pct(m.precision)} | ${pct(m.recall)} |`);
    lines.push(`False alarms: ${c.falseAlarms.join(', ') || 'none'}. Missed: ${c.missed.join(', ') || 'none'}. Candidates scored: ${c.candidateCount}.`);
    const wrong = c.rows.filter((x) => x.label !== x.predicted);
    if (wrong.length) {
      lines.push('', 'Disagreements:');
      for (const w of wrong) lines.push(`- ${w.id}: labelled ${w.label ?? 'none'}, predicted ${w.predicted ?? 'none'} (${w.reasons.join(', ')}; ${w.note})`);
    }
  }
  lines.push('', `Targets: Exact precision 1.0 ${r.targets.exactPrecision ? 'met' : 'NOT met'}; Probable precision >= 0.9 ${r.targets.probablePrecision ? 'met' : 'NOT met'}; Probable recall >= 0.85 ${r.targets.probableRecall ? 'met' : 'NOT met'}.`);
  return lines.join('\n');
}

const isMain = process.argv[1] && import.meta.url.endsWith(process.argv[1].replace(/\\/g, '/').split('/').pop()!);
if (isMain) {
  const report = await runEval();
  const { mkdirSync, writeFileSync } = await import('node:fs');
  mkdirSync(new URL('./out/', import.meta.url), { recursive: true });
  writeFileSync(new URL('./out/offline.json', import.meta.url), JSON.stringify(report, null, 2));
  console.log(formatReport(report));
}
