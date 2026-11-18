/**
 * Claim blame: for a correction, find the earliest version in the contiguous run of versions
 * (ending at `fromVersion`) that stated the wrong claim. A value that was removed and later
 * re-added starts a new run, so the window begins at the re-add, not the first ever mention.
 */
import type { Block } from './adf.js';
import { negationCount } from './claims.js';
import { termSimilarity } from './diff.js';
import { similarity, splitSentences } from './text.js';
import { extractValues, kindOfKey, type ValueOptions } from './values.js';

export interface VersionSnapshot {
  version: number;
  createdAt: string;
  authorId: string | null;
  blocks: readonly Block[];
}

export interface BlameClaim {
  oldValueKey: string | null;
  oldSentence: string;
  subjectTerms: readonly { term: string; weight: number }[];
}

export interface BlameEvidence {
  version: number;
  createdAt: string;
  authorId: string | null;
  sentence: string;
}

export interface BlameResult {
  wrongSince: BlameEvidence;
  /** The version just before the run, if it exists and was loaded. */
  before: (BlameEvidence & { valueKeys: string[] }) | null;
  reachedFirstVersion: boolean;
  missingVersions: number[];
  walked: number;
  confidence: number;
}

export interface BlameOptions {
  maxVersions?: number;
  values?: ValueOptions;
}

export type VersionLoader = (version: number) => Promise<VersionSnapshot | null>;

export async function blameClaim(claim: BlameClaim, fromVersion: number, load: VersionLoader, options: BlameOptions = {}): Promise<BlameResult | null> {
  const max = options.maxVersions ?? 250;
  const start = await load(fromVersion);
  if (!start) return null;
  const first = findClaim(start, claim, options.values);
  if (!first) return null;

  let earliest: BlameEvidence = evidence(start, first);
  const missing: number[] = [];
  let walked = 1;
  let before: BlameResult['before'] = null;
  let reachedFirst = fromVersion <= 1;
  for (let v = fromVersion - 1; v >= 1 && walked < max; v--) {
    walked++;
    const snap = await load(v);
    if (!snap) {
      missing.push(v);
      continue;
    }
    const hit = findClaim(snap, claim, options.values);
    if (!hit) {
      const sent = bestSentence(snap, claim, options.values);
      before = { ...evidence(snap, sent), valueKeys: sent ? extractValues(sent, options.values).map((x) => x.key) : [] };
      break;
    }
    earliest = evidence(snap, hit);
    if (v === 1) reachedFirst = true;
  }
  const confidence = Math.max(0.3, 1 - 0.1 * missing.length - (walked >= max && !before && !reachedFirst ? 0.3 : 0));
  return { wrongSince: earliest, before, reachedFirstVersion: reachedFirst, missingVersions: missing, walked, confidence };
}

function evidence(s: VersionSnapshot, sentence: string): BlameEvidence {
  return { version: s.version, createdAt: s.createdAt, authorId: s.authorId, sentence };
}

function sentences(s: VersionSnapshot): string[] {
  return s.blocks.flatMap((b) => splitSentences(b.text));
}

/** Score how well a sentence is "the same claim" as the original wrong sentence. */
function claimScore(sentence: string, claim: BlameClaim): number {
  const terms = claim.subjectTerms.filter((t) => t.weight >= 1).map((t) => t.term);
  const lower = sentence.toLowerCase();
  const subj = terms.length ? terms.filter((t) => lower.includes(t)).length / terms.length : 0;
  return Math.max(similarity(sentence, claim.oldSentence), termSimilarity(sentence, claim.oldSentence), subj);
}

function findClaim(s: VersionSnapshot, claim: BlameClaim, opts: ValueOptions | undefined): string | null {
  let best: string | null = null;
  let bestScore = 0;
  for (const sent of sentences(s)) {
    if (claim.oldValueKey) {
      if (!extractValues(sent, opts).some((v) => v.key === claim.oldValueKey)) continue;
    } else if (negationCount(sent) % 2 !== negationCount(claim.oldSentence) % 2) continue;
    const sc = claimScore(sent, claim);
    const bar = claim.oldValueKey ? 0.4 : 0.6;
    if (sc >= bar && sc > bestScore) {
      best = sent;
      bestScore = sc;
    }
  }
  return best;
}

/** The sentence that most likely held this claim before the wrong run; same-kind values break ties. */
function bestSentence(s: VersionSnapshot, claim: BlameClaim, opts: ValueOptions | undefined): string {
  const kind = claim.oldValueKey ? kindOfKey(claim.oldValueKey) : null;
  let best = '';
  let bestScore = -1;
  for (const sent of sentences(s)) {
    const sameKind = kind !== null && extractValues(sent, opts).some((v) => v.kind === kind);
    const sc = claimScore(sent, claim) + (sameKind ? 0.5 : 0);
    if (sc > bestScore) {
      best = sent;
      bestScore = sc;
    }
  }
  return best;
}
