/**
 * Forge LLMs behind the engine's `LlmClient` contract. The model ID is discovered at runtime with
 * `list()` (D11): an active Haiku-class model for extraction and rationale, a Sonnet-class model
 * for drafts, falling back to any active Claude model. The choice is cached for an hour. When no
 * model is active, or the module is not installed, `pickModel` returns null and callers use rules.
 */
import type { LlmClient, LlmRequest } from '@retract/engine';
import type { Kv } from './kv';

export type ModelRole = 'fast' | 'quality';

export interface LlmApi {
  list(): Promise<{ models: Array<{ model: string; status: string }> }>;
  chat(prompt: {
    model: string;
    messages: Array<{ role: 'system' | 'user'; content: string }>;
    max_completion_tokens?: number;
  }): Promise<{ choices: Array<{ message: { content: string | Array<{ type: 'text'; text: string }> } }>; usage?: { input_tokens?: number; output_tokens?: number } }>;
}

const CACHE_KEY = 'llm:models';
const CACHE_MS = 60 * 60 * 1000;

const PREFERENCE: Record<ModelRole, RegExp[]> = {
  fast: [/haiku/i, /sonnet/i, /claude/i],
  quality: [/sonnet/i, /opus/i, /haiku/i, /claude/i],
};

/** Prefer the newest-looking id within the first family that matches. */
export function chooseModel(active: readonly string[], role: ModelRole): string | null {
  for (const re of PREFERENCE[role]) {
    const hits = active.filter((m) => re.test(m)).sort((a, b) => b.localeCompare(a, 'en', { numeric: true }));
    if (hits[0]) return hits[0];
  }
  return null;
}

export class ModelPicker {
  constructor(
    private readonly api: LlmApi,
    private readonly kv: Kv,
    private readonly now: () => number = Date.now,
  ) {}

  async pickModel(role: ModelRole): Promise<string | null> {
    const cached = await this.kv.get<{ at: number; active: string[] }>(CACHE_KEY);
    let active = cached && this.now() - cached.at < CACHE_MS ? cached.active : null;
    if (!active) {
      try {
        const res = await this.api.list();
        active = res.models.filter((m) => m.status === 'active').map((m) => m.model);
      } catch {
        active = [];
      }
      await this.kv.set(CACHE_KEY, { at: this.now(), active });
    }
    return chooseModel(active, role);
  }
}

export interface LlmUsage {
  calls: number;
  inputTokens: number;
  outputTokens: number;
}

/** Adapter for one model. Tracks token usage so the eval panel can report cost honestly. */
export class ForgeLlmClient implements LlmClient {
  readonly usage: LlmUsage = { calls: 0, inputTokens: 0, outputTokens: 0 };

  constructor(
    private readonly api: LlmApi,
    readonly model: string,
  ) {}

  async complete(req: LlmRequest): Promise<string> {
    const res = await this.api.chat({
      model: this.model,
      messages: [
        { role: 'system', content: req.system },
        { role: 'user', content: req.user },
      ],
      max_completion_tokens: req.maxTokens ?? 800,
    });
    this.usage.calls++;
    this.usage.inputTokens += res.usage?.input_tokens ?? 0;
    this.usage.outputTokens += res.usage?.output_tokens ?? 0;
    const content = res.choices[0]?.message.content;
    if (typeof content === 'string') return content;
    return (content ?? []).map((p) => p.text).join('');
  }
}

export async function llmFor(api: LlmApi, kv: Kv, role: ModelRole, enabled: boolean): Promise<ForgeLlmClient | null> {
  if (!enabled) return null;
  const model = await new ModelPicker(api, kv).pickModel(role);
  return model ? new ForgeLlmClient(api, model) : null;
}
