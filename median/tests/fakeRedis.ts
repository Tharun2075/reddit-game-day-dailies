import type { RedisLike } from '../src/server/store';

const tick = () => new Promise<void>((res) => setTimeout(res, 0));

/** In-memory RedisLike; every call yields first so concurrent callers interleave like the real client. */
export function fakeRedis(): RedisLike & { data: Map<string, unknown>; ttls: Map<string, number> } {
  const data = new Map<string, unknown>();
  const ttls = new Map<string, number>();
  const hash = (k: string) => {
    if (!data.has(k)) data.set(k, new Map<string, string>());
    return data.get(k) as Map<string, string>;
  };
  const zset = (k: string) => {
    if (!data.has(k)) data.set(k, new Map<string, number>());
    return data.get(k) as Map<string, number>;
  };
  return {
    data,
    ttls,
    async get(k) { await tick(); return data.get(k) as string | undefined; },
    async set(k, v, o) {
      await tick();
      if (o?.nx && data.has(k)) return '';
      data.set(k, v);
      if (o?.expiration) ttls.set(k, Math.round((o.expiration.getTime() - Date.now()) / 1000));
      return 'OK';
    },
    async incrBy(k, n) { await tick(); const v = Number(data.get(k) ?? 0) + n; data.set(k, String(v)); return v; },
    async hSetNX(k, f, v) { await tick(); const h = hash(k); if (h.has(f)) return 0; h.set(f, v); return 1; },
    async hGet(k, f) { await tick(); return hash(k).get(f); },
    async hSet(k, rec) { await tick(); const h = hash(k); for (const [f, v] of Object.entries(rec)) h.set(f, v); return Object.keys(rec).length; },
    async hDel(k, fs) { await tick(); const h = hash(k); let n = 0; for (const f of fs) if (h.delete(f)) n++; return n; },
    async hGetAll(k) { await tick(); return Object.fromEntries(hash(k)); },
    async hIncrBy(k, f, n) { await tick(); const h = hash(k); const v = Number(h.get(f) ?? 0) + n; h.set(f, String(v)); return v; },
    async zAdd(k, ...ms) { await tick(); const z = zset(k); for (const m of ms) z.set(m.member, m.score); return ms.length; },
    async zRange(k) { await tick(); return [...zset(k)].map(([member, score]) => ({ member, score })).sort((a, b) => a.score - b.score); },
    async del(...ks) { await tick(); for (const k of ks) { data.delete(k); ttls.delete(k); } },
    async expire(k, sec) { await tick(); ttls.set(k, sec); },
    async zRem(k, ms) { await tick(); const z = zset(k); let n = 0; for (const m of ms) if (z.delete(m)) n++; return n; },
  };
}
