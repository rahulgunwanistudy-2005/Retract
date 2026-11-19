/**
 * App settings, stored in KVS under one key. Background work (asApp) only touches spaces and
 * projects listed here: an admin opts them in from the settings page.
 */
import { DEFAULT_THRESHOLDS, DEFAULT_TIERS, type Thresholds, type Tone, type ValueOptions } from '@retract/engine';
import { z } from 'zod';
import type { Kv } from './kv';

export const SettingsSchema = z.object({
  /** Confluence space ids whose page edits are analysed. */
  spaceIds: z.array(z.string().regex(/^\d+$/)).max(200),
  /** JSM project keys whose comments are indexed. */
  projectKeys: z.array(z.string().regex(/^[A-Z][A-Z0-9_]{0,19}$/)).max(200),
  thresholds: z.object({ theta1: z.number().min(0).max(1), theta2: z.number().min(0).max(1), k: z.number().int().min(1).max(50) }),
  /** Days of comment history kept in the index. */
  retentionDays: z.number().int().min(30).max(1095),
  llmEnabled: z.boolean(),
  tone: z.enum(['neutral', 'warm', 'brief']),
  tierVocabulary: z.array(z.string().min(1).max(40)).max(30),
  dollarCurrency: z.string().regex(/^[A-Z]{3}$/),
  dateOrder: z.enum(['MDY', 'DMY']),
  /** Post corrections as public replies (default) or internal notes for the agent to forward. */
  replyVisibility: z.enum(['public', 'internal']),
});

export type Settings = z.infer<typeof SettingsSchema>;

export const DEFAULT_SETTINGS: Settings = {
  spaceIds: [],
  projectKeys: [],
  thresholds: { ...DEFAULT_THRESHOLDS },
  retentionDays: 365,
  llmEnabled: true,
  tone: 'neutral',
  tierVocabulary: [...DEFAULT_TIERS],
  dollarCurrency: 'USD',
  dateOrder: 'MDY',
  replyVisibility: 'public',
};

const KEY = 'settings:v1';

export async function loadSettings(kv: Kv): Promise<Settings> {
  const raw = await kv.get<unknown>(KEY);
  const parsed = SettingsSchema.safeParse({ ...DEFAULT_SETTINGS, ...(raw && typeof raw === 'object' ? raw : {}) });
  return parsed.success ? parsed.data : { ...DEFAULT_SETTINGS };
}

export async function saveSettings(kv: Kv, patch: Partial<Settings>): Promise<Settings> {
  const next = SettingsSchema.parse({ ...(await loadSettings(kv)), ...patch });
  await kv.set(KEY, next);
  return next;
}

export function valueOptions(s: Settings): ValueOptions {
  return { tierVocabulary: s.tierVocabulary, dollarCurrency: s.dollarCurrency, dateOrder: s.dateOrder };
}

export function thresholds(s: Settings): Thresholds {
  return s.thresholds;
}

export function tone(s: Settings): Tone {
  return s.tone;
}
