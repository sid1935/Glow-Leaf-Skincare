import { Redis } from '@upstash/redis';

// Upstash Redis when env is set (Vercel); in-memory otherwise (local/tests).
// shortcut: in-memory is per-process, only for local use; never rely on it on Vercel.
const url = process.env.UPSTASH_REDIS_REST_URL || process.env.KV_REST_API_URL;
const token = process.env.UPSTASH_REDIS_REST_TOKEN || process.env.KV_REST_API_TOKEN;
const redis = url && token ? new Redis({ url, token }) : null;
const mem = (globalThis.__glowleafMem ??= new Map());

export const get = async (k) => (redis ? redis.get(k) : mem.get(k) ?? null);
export const set = async (k, v) => (redis ? redis.set(k, v) : void mem.set(k, structuredClone(v)));
