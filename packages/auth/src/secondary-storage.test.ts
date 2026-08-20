import { beforeEach, describe, expect, it } from "vitest";
import { memoizedSecondaryStorage } from "./secondary-storage";

interface StubKV {
  namespace: KVNamespace;
  store: Map<string, string>;
  reads: string[];
  puts: Array<{ key: string; value: string; options?: KVNamespacePutOptions }>;
  deletes: string[];
}

function stubKv(seed: Record<string, string> = {}): StubKV {
  const store = new Map(Object.entries(seed));
  const reads: string[] = [];
  const puts: StubKV["puts"] = [];
  const deletes: string[] = [];

  const namespace = {
    get: async (key: string) => {
      reads.push(key);
      return store.get(key) ?? null;
    },
    put: async (key: string, value: string, options?: KVNamespacePutOptions) => {
      puts.push({ key, value, options });
      store.set(key, value);
    },
    delete: async (key: string) => {
      deletes.push(key);
      store.delete(key);
    },
  } as unknown as KVNamespace;

  return { namespace, store, reads, puts, deletes };
}

/** Manual clock so the TTL can be advanced without touching real timers. */
function clock(start = 1_000_000) {
  let current = start;
  return {
    now: () => current,
    advance: (ms: number) => {
      current += ms;
    },
  };
}

describe("memoizedSecondaryStorage", () => {
  let kv: StubKV;

  beforeEach(() => {
    kv = stubKv({ "auth:session-1": "value-1" });
  });

  it("serves a repeated get from the memo, hitting KV once", async () => {
    const storage = memoizedSecondaryStorage(kv.namespace);

    expect(await storage.get("session-1")).toBe("value-1");
    expect(await storage.get("session-1")).toBe("value-1");
    expect(await storage.get("session-1")).toBe("value-1");

    expect(kv.reads).toEqual(["auth:session-1"]);
  });

  it("prefixes keys with auth: and clamps the ttl to a 60s floor", async () => {
    const storage = memoizedSecondaryStorage(kv.namespace);

    await storage.set("session-2", "value-2", 5);
    await storage.set("session-3", "value-3", 900);
    await storage.set("session-4", "value-4");

    expect(kv.puts).toEqual([
      { key: "auth:session-2", value: "value-2", options: { expirationTtl: 60 } },
      { key: "auth:session-3", value: "value-3", options: { expirationTtl: 900 } },
      { key: "auth:session-4", value: "value-4", options: undefined },
    ]);
  });

  it("serves the value written by set without a KV read", async () => {
    const storage = memoizedSecondaryStorage(kv.namespace);

    await storage.set("session-1", "fresh-value", 600);

    expect(await storage.get("session-1")).toBe("fresh-value");
    expect(kv.reads).toEqual([]);
  });

  it("drops the memo entry on delete so the next get hits KV", async () => {
    const storage = memoizedSecondaryStorage(kv.namespace);

    expect(await storage.get("session-1")).toBe("value-1");
    await storage.delete("session-1");

    expect(kv.deletes).toEqual(["auth:session-1"]);
    expect(await storage.get("session-1")).toBeNull();
    expect(kv.reads).toEqual(["auth:session-1", "auth:session-1"]);
  });

  it("re-reads KV once an entry is older than the 30s ttl", async () => {
    const time = clock();
    const storage = memoizedSecondaryStorage(kv.namespace, { now: time.now });

    expect(await storage.get("session-1")).toBe("value-1");

    time.advance(29_999);
    expect(await storage.get("session-1")).toBe("value-1");
    expect(kv.reads).toHaveLength(1);

    time.advance(2);
    kv.store.set("auth:session-1", "rotated");
    expect(await storage.get("session-1")).toBe("rotated");
    expect(kv.reads).toHaveLength(2);
  });

  it("does not memoize a miss, so a later sign-in is visible immediately", async () => {
    const storage = memoizedSecondaryStorage(kv.namespace);

    expect(await storage.get("session-9")).toBeNull();
    expect(await storage.get("session-9")).toBeNull();
    expect(kv.reads).toEqual(["auth:session-9", "auth:session-9"]);

    kv.store.set("auth:session-9", "signed-in");
    expect(await storage.get("session-9")).toBe("signed-in");
  });

  it("memoizes the admin plugin's active-sessions key like any other", async () => {
    kv = stubKv({ "auth:active-sessions-user-1": '["token-a"]' });
    const storage = memoizedSecondaryStorage(kv.namespace);

    expect(await storage.get("active-sessions-user-1")).toBe('["token-a"]');
    expect(await storage.get("active-sessions-user-1")).toBe('["token-a"]');
    expect(kv.reads).toEqual(["auth:active-sessions-user-1"]);

    await storage.delete("active-sessions-user-1");
    expect(kv.deletes).toEqual(["auth:active-sessions-user-1"]);
    expect(await storage.get("active-sessions-user-1")).toBeNull();
  });

  it("evicts the oldest-inserted key once the 500 entry cap is passed", async () => {
    const seed: Record<string, string> = {};
    for (let i = 0; i < 501; i++) seed[`auth:k${i}`] = `v${i}`;
    kv = stubKv(seed);
    const storage = memoizedSecondaryStorage(kv.namespace);

    for (let i = 0; i < 500; i++) await storage.get(`k${i}`);
    expect(kv.reads).toHaveLength(500);

    // Entry 501 pushes k0, the oldest insertion, out of the memo.
    await storage.get("k500");
    expect(kv.reads).toHaveLength(501);

    await storage.get("k0");
    expect(kv.reads).toHaveLength(502);

    // Re-reading k0 re-inserted it at the newest position, which in turn evicted
    // k1. k2 is the oldest survivor and still answers from the memo.
    await storage.get("k2");
    expect(kv.reads).toHaveLength(502);
  });

  it("keeps eviction order insertion-based when a key is refreshed", async () => {
    const seed: Record<string, string> = {};
    for (let i = 0; i < 502; i++) seed[`auth:k${i}`] = `v${i}`;
    kv = stubKv(seed);
    const storage = memoizedSecondaryStorage(kv.namespace);

    for (let i = 0; i < 500; i++) await storage.get(`k${i}`);

    // Re-writing k0 moves it to the newest position, so k1 becomes the oldest.
    await storage.set("k0", "refreshed", 600);
    await storage.get("k500");
    await storage.get("k501");

    kv.reads.length = 0;
    expect(await storage.get("k0")).toBe("refreshed");
    expect(kv.reads).toEqual([]);

    await storage.get("k1");
    expect(kv.reads).toEqual(["auth:k1"]);
  });
});
