/**
 * better-auth's secondaryStorage, backed by KV with a per-isolate read memo.
 *
 * Every request on the admin API resolves a session through this, because
 * requireAdmin is mounted globally there, and the public API resolves one on
 * every /v1/me and /v1/images route behind requireUser. Without the memo that is
 * one KV read per request. Repeat reads of the same key inside one isolate are
 * pure waste.
 *
 * The memo treats every key uniformly, which is what we want: the `admin()`
 * plugin also routes `active-sessions-<userId>` through this storage, and
 * bearer() resolves the same session tokens as the cookie path, so all of them
 * benefit from the same memo and all of them are invalidated the same way.
 *
 * Staleness: a value cached here can be up to MEMO_TTL_MS behind another
 * isolate's write. That is the same class of staleness KV itself has while a
 * write propagates between PoPs, and sessions are already eventually consistent
 * for that reason, so the memo does not introduce a new failure mode. It only
 * removes repeat reads within one isolate. Writes and deletes go to KV first and
 * then update the local entry, so the isolate that performed them is never the
 * one serving a stale read.
 *
 * Misses are deliberately not memoized: caching a null would let a sign-out
 * followed by a sign-in serve "no session" for up to 30s on the isolate that
 * observed the gap.
 */

/** Local entries live this long before the isolate re-reads KV. */
const MEMO_TTL_MS = 30_000;
/** Hard cap on memo size, evicting oldest-inserted first (Map insertion order). */
const MEMO_MAX_ENTRIES = 500;

/** The shape better-auth expects from `secondaryStorage`. */
export interface SecondaryStorage {
  get(key: string): Promise<string | null>;
  set(key: string, value: string, ttl?: number): Promise<void>;
  delete(key: string): Promise<void>;
}

interface MemoEntry {
  value: string;
  expiresAt: number;
}

export interface MemoizedSecondaryStorageOptions {
  /** Injectable clock, for tests. Defaults to `Date.now`. */
  now?: () => number;
}

export function memoizedSecondaryStorage(
  kv: KVNamespace,
  options: MemoizedSecondaryStorageOptions = {},
): SecondaryStorage {
  const now = options.now ?? Date.now;
  const memo = new Map<string, MemoEntry>();

  const remember = (key: string, value: string) => {
    // Re-inserting has to drop the old entry first, otherwise the key keeps its
    // original position and eviction order stops matching insertion order.
    memo.delete(key);
    memo.set(key, { value, expiresAt: now() + MEMO_TTL_MS });
    while (memo.size > MEMO_MAX_ENTRIES) {
      const oldest = memo.keys().next();
      if (oldest.done) break;
      memo.delete(oldest.value);
    }
  };

  return {
    get: async (key) => {
      const hit = memo.get(key);
      if (hit && hit.expiresAt > now()) return hit.value;
      if (hit) memo.delete(key);

      const value = await kv.get(`auth:${key}`);
      if (value !== null) remember(key, value);
      return value;
    },
    set: async (key, value, ttl) => {
      await kv.put(`auth:${key}`, value, ttl ? { expirationTtl: Math.max(60, ttl) } : undefined);
      remember(key, value);
    },
    delete: async (key) => {
      await kv.delete(`auth:${key}`);
      memo.delete(key);
    },
  };
}
