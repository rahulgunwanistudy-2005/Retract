/** Forge KVS adapter for the `Kv` contract. */
import { kvs } from '@forge/kvs';
import type { Kv } from './kv';

export const forgeKv: Kv = {
  async get<T>(key: string): Promise<T | undefined> {
    return (await kvs.get<T>(key)) ?? undefined;
  },
  async set<T>(key: string, value: T): Promise<void> {
    await kvs.set(key, value as never);
  },
  async delete(key: string): Promise<void> {
    await kvs.delete(key);
  },
};
