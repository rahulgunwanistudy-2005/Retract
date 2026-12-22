/** Shapes returned by the resolvers (src/services/api.ts). Kept in step by hand; the UI never imports backend code. */
export type Tier = 'exact' | 'probable' | 'possible';
export type ExposureState = 'held' | 'drafted' | 'approved' | 'sending' | 'sent' | 'dismissed' | 'failed';
export type RetractionState = 'scanning' | 'ready' | 'remediating' | 'closed';

export interface Counts {
  exact: number;
  probable: number;
  possible: number;
  sent: number;
  candidates: number;
}

export interface RetractionSummary {
  id: string;
  state: RetractionState;
  counts: Counts;
  page: { id: string; title: string; url: string | null };
  subject: string;
  attribute: string;
  oldValue: string | null;
  newValue: string | null;
  wrongSinceVersion: number;
  wrongSinceAt: string;
  correctedAt: string;
  createdAt: string;
}

export interface ExposureView {
  id: string;
  issueKey: string;
  toldAt: string;
  tier: Tier;
  score: number;
  reasons: string[];
  isPublic: boolean;
  linksPage: boolean;
  evidence: Array<{ text: string; offset: number }>;
  state: ExposureState;
  draft: string | null;
  draftSource: 'template' | 'llm' | 'human' | null;
  decidedBy: string | null;
  decidedAt: string | null;
  dismissReason: string | null;
  sentCommentId: string | null;
  error: string | null;
}

export interface Overview {
  isAdmin: boolean;
  configured: boolean;
  index: { comments: number; lastIndexedAt: string | null };
  backfill: { id: string; state: string; done: number; updatedAt: string; error: string | null } | null;
  retractions: RetractionSummary[];
}

export interface VersionMark {
  number: number;
  createdAt: string;
  authorId: string | null;
  minorEdit: boolean;
}

export interface RetractionDetail {
  retraction: RetractionSummary;
  claim: { oldSentence: string; newSentence: string | null; fromVersion: number; toVersion: number; classifiedBy: string | null; classifiedAt: string | null } | null;
  pageVisible: boolean;
  versions: VersionMark[];
  exposures: ExposureView[];
}

export interface PageClaim {
  id: string;
  status: 'pending' | 'correction' | 'change' | 'ignored';
  fromVersion: number;
  toVersion: number;
  subject: string;
  attribute: string;
  oldSentence: string;
  newSentence: string | null;
  oldValue: string | null;
  newValue: string | null;
  suggestion: 'correction' | 'change' | 'unsure';
  suggestionReason: string | null;
  suggestionSignals: string[];
  wrongSince: { version: number; at: string } | null;
  extractor: 'rule' | 'llm' | 'rule+llm';
  classifiedBy: string | null;
  retractionId: string | null;
}

export interface PageClaims {
  monitored: boolean;
  /** The latest version is still being compared with the one before it. */
  reading: boolean;
  canEdit: boolean;
  claims: PageClaim[];
}

export interface Settings {
  spaceIds: string[];
  projectKeys: string[];
  thresholds: { theta1: number; theta2: number; k: number };
  retentionDays: number;
  llmEnabled: boolean;
  tone: 'neutral' | 'warm' | 'brief';
  tierVocabulary: string[];
  dollarCurrency: string;
  dateOrder: 'MDY' | 'DMY';
  replyVisibility: 'public' | 'internal';
}

export interface SettingsView {
  settings: Settings;
  options: { projects: Array<{ key: string; name: string }>; spaces: Array<{ id: string; key: string; name: string }> };
}

export type DecisionOutcome = { ok: true } | { ok: false; reason: 'not_found' | 'invalid_state' | 'needs_draft' | 'bad_draft' };
export type SendOutcome = 'sent' | 'already_sent' | 'not_approved' | 'forbidden' | 'failed' | 'not_found';
