import { invoke } from '@forge/bridge';

export type Result<T> = { ok: true; data: T } | { ok: false; error: 'forbidden'; need: string } | { ok: false; error: 'failed' };

/** Every resolver returns a Result. Invoke may wrap it with metadata; unwrap that form too. */
export async function call<T>(key: string, payload: Record<string, unknown> = {}): Promise<Result<T>> {
  try {
    const res = (await invoke<Result<T>>(key, payload)) as Result<T> | { body: Result<T> } | undefined;
    if (!res) return { ok: false, error: 'failed' };
    return 'ok' in res ? res : res.body;
  } catch {
    return { ok: false, error: 'failed' };
  }
}
