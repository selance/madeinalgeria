import { describe, expect, it, vi } from "vitest";
import { ReferenceService, type ReferenceKV } from "./service";
import type { ReferenceRepo } from "./repo";

/** Records every key read so tests can count KV operations, not just results. */
function fakeKv(): ReferenceKV & { data: Map<string, string>; gets: string[] } {
  const data = new Map<string, string>();
  const gets: string[] = [];
  return {
    data,
    gets,
    async get(key) {
      gets.push(key);
      return data.get(key) ?? null;
    },
    async put(key, value) {
      data.set(key, value);
    },
  };
}

function versionGets(kv: { gets: string[] }): number {
  return kv.gets.filter((key) => key === "ref:version").length;
}

function fakeRepo(calls: { count: number }) {
  return {
    listLanguages: async () => {
      calls.count++;
      return [{ id: 1, code: "fr", name: "Français" }];
    },
    listCountries: async () => {
      calls.count++;
      return [{ id: 1, code: "DZ", name: "Algeria", names: {} }];
    },
    listCategories: async () => {
      calls.count++;
      return [{ id: 1, slug: "food", sortOrder: 0, isActive: true, names: {} }];
    },
    listStates: async () => {
      calls.count++;
      return [
        { id: 1, countryId: 1, code: "16", isActive: true, names: { fr: "Alger" } },
        { id: 2, countryId: 2, code: null, isActive: true, names: {} },
      ];
    },
  } as unknown as ReferenceRepo;
}

describe("ReferenceService caching", () => {
  it("hits the repo once, then serves from KV", async () => {
    const calls = { count: 0 };
    const service = new ReferenceService(fakeRepo(calls), fakeKv());

    const first = await service.listLanguages();
    const second = await service.listLanguages();

    expect(first).toEqual(second);
    expect(calls.count).toBe(1);
  });

  it("invalidate() bumps the version so the next read reloads", async () => {
    const calls = { count: 0 };
    const service = new ReferenceService(fakeRepo(calls), fakeKv());

    await service.listLanguages();
    await service.invalidate();
    await service.listLanguages();

    expect(calls.count).toBe(2);
  });

  it("filters states by countryId on top of the shared cache entry", async () => {
    const calls = { count: 0 };
    const service = new ReferenceService(fakeRepo(calls), fakeKv());

    const all = await service.listStates();
    const dz = await service.listStates(1);

    expect(all).toHaveLength(2);
    expect(dz).toHaveLength(1);
    expect(dz[0]?.countryId).toBe(1);
    expect(calls.count).toBe(1);
  });

  it("falls through to the repo when KV throws", async () => {
    const calls = { count: 0 };
    const broken: ReferenceKV = {
      get: async () => {
        throw new Error("kv down");
      },
      put: async () => {
        throw new Error("kv down");
      },
    };
    const service = new ReferenceService(fakeRepo(calls), broken);

    const langs = await service.listLanguages();
    expect(langs).toHaveLength(1);
    expect(calls.count).toBe(1);
  });
});

describe("ReferenceService isolate memo", () => {
  it("serves a repeated entity read without touching KV again", async () => {
    const kv = fakeKv();
    const service = new ReferenceService(fakeRepo({ count: 0 }), kv);

    await service.listLanguages();
    const afterFirst = kv.gets.length;
    const second = await service.listLanguages();

    expect(second).toHaveLength(1);
    expect(kv.gets.length).toBe(afterFirst);
  });

  it("reads the version key once for five concurrent reads", async () => {
    const kv = fakeKv();
    const service = new ReferenceService(fakeRepo({ count: 0 }), kv);

    await Promise.all([
      service.listLanguages(),
      service.listCountries(),
      service.listStates(),
      service.listCategories(),
      service.listStates(1),
    ]);

    expect(versionGets(kv)).toBe(1);
  });

  it("uses the new version right after invalidate(), with no stale payload", async () => {
    const calls = { count: 0 };
    const kv = fakeKv();
    const service = new ReferenceService(fakeRepo(calls), kv);

    await service.listLanguages();
    expect(kv.data.has("ref:v0:languages")).toBe(true);

    await service.invalidate();
    kv.gets.length = 0;
    await service.listLanguages();

    // The writer's memo was patched in place, so no version read at all, and
    // the payload came from the new version's key rather than the old memo.
    expect(versionGets(kv)).toBe(0);
    expect(kv.gets).toContain("ref:v1:languages");
    expect(kv.data.has("ref:v1:languages")).toBe(true);
    expect(calls.count).toBe(2);
  });

  it("re-reads the version key once the 30s memo window expires", async () => {
    vi.useFakeTimers();
    try {
      const kv = fakeKv();
      const service = new ReferenceService(fakeRepo({ count: 0 }), kv);

      await service.listLanguages();
      expect(versionGets(kv)).toBe(1);

      vi.setSystemTime(Date.now() + 29_000);
      await service.listLanguages();
      expect(versionGets(kv)).toBe(1);

      vi.setSystemTime(Date.now() + 2_000);
      await service.listLanguages();
      expect(versionGets(kv)).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });
});
