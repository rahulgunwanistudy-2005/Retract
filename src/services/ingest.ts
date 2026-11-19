/**
 * Page edit -> claim changes. Runs asApp in a queue consumer, only for opted-in spaces.
 *
 * 1. Read the current version and snapshot its blocks.
 * 2. Diff against the last ingested version (or version - 1 on first sight).
 * 3. Extract claims by rule; send unexplained factual-looking edits to the LLM when enabled.
 * 4. Blame each old claim back through history to find when it became wrong.
 * 5. Suggest correction vs change and store everything as pending for the editor.
 */
import {
  analyseEdit,
  blameClaim,
  ClaimJudgement,
  claimCacheKey,
  claimPrompt,
  contentTerms,
  llmJson,
  suggestClassification,
  toBlocks,
  type Block,
  type BlameResult,
  type ExtractedClaim,
  type LlmClient,
  type SentenceChange,
  type VersionSnapshot,
} from '@retract/engine';
import { insertClaims, type NewClaim } from '../db/claims';
import { getPage, getSnapshot, markIngested, saveSnapshot, upsertPage, type Snapshot } from '../db/pages';
import type { ConfluenceClient } from '../platform/confluence';
import { valueOptions } from '../platform/settings';
import { confluenceApp, llmOf, settingsOf, type Deps } from './deps';

export type IngestStatus = 'not_found' | 'not_monitored' | 'up_to_date' | 'first_version' | 'no_previous' | 'ingested';

export interface IngestResult {
  status: IngestStatus;
  version: number;
  claims: number;
  llmClaims: number;
}

const MAX_LLM_CANDIDATES = 8;

/** Snapshot loader backed by the DB, falling back to the API (and caching what it fetched). */
export function snapshotLoader(d: Deps, client: ConfluenceClient, pageId: string): (version: number) => Promise<Snapshot | null> {
  const memo = new Map<number, Promise<Snapshot | null>>();
  return (version) => {
    let p = memo.get(version);
    if (!p) {
      p = (async () => {
        const stored = await getSnapshot(d.db, pageId, version);
        if (stored) return stored;
        const page = await client.getPage(pageId, { version });
        if (!page?.body || page.version.number !== version) return null;
        const snap: Snapshot = { pageId, version, authorId: page.version.authorId, createdAt: page.version.createdAt, message: page.version.message || null, blocks: toBlocks(page.body) };
        await saveSnapshot(d.db, snap);
        return snap;
      })();
      memo.set(version, p);
    }
    return p;
  };
}

export async function ingestPage(d: Deps, pageId: string, opts: { ignoreOptIn?: boolean } = {}): Promise<IngestResult> {
  const settings = await settingsOf(d);
  const client = confluenceApp(d);
  const page = await client.getPage(pageId);
  if (!page?.body) return { status: 'not_found', version: 0, claims: 0, llmClaims: 0 };
  if (!opts.ignoreOptIn && !settings.spaceIds.includes(page.spaceId)) return { status: 'not_monitored', version: page.version.number, claims: 0, llmClaims: 0 };

  const known = await getPage(d.db, pageId);
  const spaceKey = known?.spaceKey || (await client.getSpaceKey(page.spaceId)) || '';
  await upsertPage(d.db, { pageId, spaceId: page.spaceId, spaceKey, title: page.title, latestVersion: page.version.number, webUrl: page.webUrl, updatedAt: page.version.createdAt });

  const version = page.version.number;
  const last = known?.lastIngestedVersion ?? 0;
  if (version <= last) return { status: 'up_to_date', version, claims: 0, llmClaims: 0 };

  const current: Snapshot = { pageId, version, authorId: page.version.authorId, createdAt: page.version.createdAt, message: page.version.message || null, blocks: toBlocks(page.body) };
  await saveSnapshot(d.db, current);

  const prevVersion = last > 0 ? last : version - 1;
  if (prevVersion < 1) {
    await markIngested(d.db, pageId, version);
    return { status: 'first_version', version, claims: 0, llmClaims: 0 };
  }
  const load = snapshotLoader(d, client, pageId);
  const previous = await load(prevVersion);
  if (!previous) {
    await markIngested(d.db, pageId, version);
    return { status: 'no_previous', version, claims: 0, llmClaims: 0 };
  }

  const values = valueOptions(settings);
  const analysis = analyseEdit(previous.blocks, current.blocks, { values });
  const llm = analysis.llmCandidates.length ? await llmOf(d, settings, 'fast') : null;
  const llmClaims = llm ? await judgeWithLlm(d, llm, analysis.llmCandidates.slice(0, MAX_LLM_CANDIDATES)) : [];
  const all = [...analysis.claims, ...llmClaims];

  const loader = async (v: number): Promise<VersionSnapshot | null> => load(v);
  const rows: NewClaim[] = [];
  for (const claim of all) {
    const blame = await blameClaim({ oldValueKey: claim.oldValue?.key ?? null, oldSentence: claim.oldSentence, subjectTerms: claim.subjectTerms }, prevVersion, loader, { values });
    const suggestion = suggestClassification({
      versionMessage: current.message,
      oldValueKey: claim.oldValue?.key ?? null,
      newValueKey: claim.newValue?.key ?? null,
      newSentence: claim.newSentence,
      blame,
      editedAt: current.createdAt,
    });
    rows.push({
      pageId,
      fromVersion: prevVersion,
      toVersion: version,
      claim,
      suggestion: suggestion.suggestion,
      suggestionReason: suggestion.reason,
      suggestionSignals: suggestion.signals,
      wrongSince: wrongSinceOf(blame, previous, claim),
      now: d.now(),
    });
  }
  const inserted = await insertClaims(d.db, rows);
  await markIngested(d.db, pageId, version);
  return { status: 'ingested', version, claims: inserted.length, llmClaims: llmClaims.length };
}

function wrongSinceOf(blame: BlameResult | null, previous: Snapshot, claim: ExtractedClaim): NewClaim['wrongSince'] {
  if (blame) return { version: blame.wrongSince.version, at: blame.wrongSince.createdAt, authorId: blame.wrongSince.authorId, sentence: blame.wrongSince.sentence };
  return { version: previous.version, at: previous.createdAt, authorId: previous.authorId, sentence: claim.oldSentence };
}

/** Ask the model about edits no rule explained. Judgements are cached by sentence pair. */
async function judgeWithLlm(d: Deps, llm: LlmClient, changes: readonly SentenceChange[]): Promise<ExtractedClaim[]> {
  const out: ExtractedClaim[] = [];
  for (const change of changes) {
    if (!change.oldSentence) continue;
    const key = `llm:claim:${claimCacheKey(change)}`;
    let judgement = await d.kv.get<ClaimJudgement>(key);
    if (!judgement) {
      const res = await llmJson(llm, claimPrompt(change), ClaimJudgement);
      if (!res.ok) continue;
      judgement = res.value;
      await d.kv.set(key, judgement);
    }
    if (!judgement.isFactualChange || judgement.confidence < 0.6) continue;
    const block = (change.oldBlock ?? change.newBlock) as Block;
    const primary = contentTerms(judgement.subject);
    const context = block.context.flatMap((c) => contentTerms(c)).filter((t) => !primary.includes(t));
    out.push({
      kind: 'statement',
      oldSentence: change.oldSentence,
      newSentence: change.newSentence,
      blockPath: block.path,
      context: block.context,
      subject: judgement.subject.toLowerCase(),
      subjectTerms: [...new Set(primary)].map((term) => ({ term, weight: 1 })).concat([...new Set(context)].map((term) => ({ term, weight: 0.5 }))),
      attribute: judgement.attribute,
      oldValue: null,
      newValue: null,
      extractor: 'llm',
      confidence: judgement.confidence,
    });
  }
  return out;
}
