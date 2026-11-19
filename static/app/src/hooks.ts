import { useCallback, useEffect, useRef, useState } from 'react';
import { realtime } from '@forge/bridge';
import { call, type Result } from './api';

/** Load a resolver result, with a reload function and an optional refresh interval. */
export function useResolver<T>(key: string, payload: Record<string, unknown> = {}, refreshMs?: number) {
  const [result, setResult] = useState<Result<T> | null>(null);
  const body = JSON.stringify(payload);
  const alive = useRef(true);
  const load = useCallback(async () => {
    const r = await call<T>(key, JSON.parse(body) as Record<string, unknown>);
    if (alive.current) setResult(r);
  }, [key, body]);
  useEffect(() => {
    alive.current = true;
    void load();
    return () => {
      alive.current = false;
    };
  }, [load]);
  useEffect(() => {
    if (!refreshMs) return;
    const t = setInterval(() => void load(), refreshMs);
    return () => clearInterval(t);
  }, [load, refreshMs]);
  return { result, reload: load };
}

/** Reload when the backend publishes progress on the shared channel. Best effort; polling covers gaps. */
export function useProgress(onEvent: () => void): void {
  const cb = useRef(onEvent);
  cb.current = onEvent;
  useEffect(() => {
    let sub: { unsubscribe: () => Promise<void> } | null = null;
    let closed = false;
    realtime
      .subscribeGlobal('retract-progress', () => cb.current())
      .then((s) => {
        if (closed) void s.unsubscribe();
        else sub = s;
      })
      .catch(() => undefined);
    return () => {
      closed = true;
      if (sub) void sub.unsubscribe();
    };
  }, []);
}
