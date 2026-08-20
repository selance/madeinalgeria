import { describe, expect, it, vi } from "vitest";
import type { GitHubClient, GitHubRepoData } from "@mia/contracts";
import type { NewProjectRow, ProjectRow, ProjectsRepo } from "./repo";
import { ProjectsService, repoFullNameFromUrl, toPublicProject, type ProjectsKV } from "./service";

/**
 * In-memory KV double, enough for the versioned-cache idiom. `gets` records
 * every key read, so tests can count KV operations and not just results.
 */
function memoryKV(): ProjectsKV & { store: Map<string, string>; gets: string[] } {
  const store = new Map<string, string>();
  const gets: string[] = [];
  return {
    store,
    gets,
    async get(key) {
      gets.push(key);
      return store.get(key) ?? null;
    },
    async put(key, value) {
      store.set(key, value);
    },
  };
}

function versionGets(kv: { gets: string[] }): number {
  return kv.gets.filter((key) => key === "projects:version").length;
}

function ghRepo(overrides: Partial<GitHubRepoData> = {}): GitHubRepoData {
  return {
    fullName: "someone/cool-lib",
    name: "cool-lib",
    description: "A cool library",
    htmlUrl: "https://github.com/someone/cool-lib",
    homepage: null,
    stars: 42,
    forks: 3,
    language: "TypeScript",
    topics: ["algeria"],
    license: "MIT",
    isArchived: false,
    isFork: false,
    isPrivate: false,
    ownerLogin: "someone",
    ownerAvatarUrl: "https://avatars.githubusercontent.com/u/1",
    ownerType: "User",
    createdAt: "2023-01-01T00:00:00Z",
    pushedAt: "2026-07-01T00:00:00Z",
    ...overrides,
  };
}

function row(overrides: Partial<ProjectRow> = {}): ProjectRow {
  const now = new Date();
  return {
    id: 1,
    slug: "cool-lib",
    repoFullName: "someone/cool-lib",
    name: "cool-lib",
    description: "A cool library",
    descriptionAr: null,
    readmeExcerpt: null,
    htmlUrl: "https://github.com/someone/cool-lib",
    homepage: null,
    stars: 42,
    forks: 3,
    primaryLanguage: "TypeScript",
    topics: ["algeria"],
    license: "MIT",
    isArchived: false,
    ownerLogin: "someone",
    ownerAvatarUrl: null,
    ownerType: "User",
    categoryId: null,
    status: "approved",
    isFeatured: false,
    source: "seed",
    submitterEmail: null,
    submissionNotes: null,
    reviewNotes: null,
    repoCreatedAt: new Date("2023-01-01"),
    repoPushedAt: new Date("2026-07-01"),
    approvedAt: null,
    syncedAt: null,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

type RepoStub = {
  [K in keyof ProjectsRepo]: ProjectsRepo[K] extends (...args: infer A) => infer R
    ? ReturnType<typeof vi.fn<(...args: A) => R>>
    : never;
};

function repoStub(overrides: Partial<RepoStub> = {}): RepoStub {
  return {
    listPublic: vi.fn(async () => ({ items: [], totalCount: 0 })),
    listFeatured: vi.fn(async () => []),
    languageFacets: vi.fn(async () => []),
    getBySlug: vi.fn(async () => undefined),
    listApprovedSlugs: vi.fn(async () => []),
    listApprovedForSitemap: vi.fn(async () => []),
    listRecentApproved: vi.fn(async () => []),
    ownerFacets: vi.fn(async () => []),
    listApprovedTopics: vi.fn(async () => []),
    getByRepoFullName: vi.fn(async () => undefined),
    listAllSlugs: vi.fn(async () => new Set<string>()),
    insert: vi.fn(async (input: NewProjectRow) => row(input as Partial<ProjectRow>)),
    listAdmin: vi.fn(async () => ({ items: [], totalCount: 0 })),
    countsByStatus: vi.fn(async () => ({})),
    getById: vi.fn(async () => undefined),
    update: vi.fn(async () => undefined),
    bulkUpdate: vi.fn(async (ids: readonly number[]) => [...ids]),
    listRelated: vi.fn(async () => []),
    topOwnersByStars: vi.fn(async () => []),
    ownerStats: vi.fn(async () => ({
      projectCount: 0,
      totalStars: 0,
      totalForks: 0,
      firstPublished: null,
      lastActive: null,
      languages: [],
    })),
    countPendingAtLeastStars: vi.fn(async () => 0),
    reviewPendingAtLeastStars: vi.fn(async () => 0),
    ...overrides,
  };
}

function service(repo: RepoStub, github: GitHubClient, kv = memoryKV()) {
  return new ProjectsService(repo as unknown as ProjectsRepo, kv, github);
}

const githubStub = (repo: GitHubRepoData | null): GitHubClient => ({
  getRepo: async () => repo,
});

describe("repoFullNameFromUrl", () => {
  it("normalizes case and trailing slash", () => {
    expect(repoFullNameFromUrl("https://github.com/Someone/Cool-Lib/")).toBe("someone/cool-lib");
  });
});

describe("toPublicProject", () => {
  it("derives isActive from the 365-day push window", () => {
    const now = new Date("2026-07-18T00:00:00Z");
    const fresh = toPublicProject(row({ repoPushedAt: new Date("2025-08-01") }), now);
    const stale = toPublicProject(row({ repoPushedAt: new Date("2025-07-01") }), now);
    const never = toPublicProject(row({ repoPushedAt: null }), now);
    expect(fresh.isActive).toBe(true);
    expect(stale.isActive).toBe(false);
    expect(never.isActive).toBe(false);
  });
});

describe("submit", () => {
  it("inserts a pending submission with GitHub metadata", async () => {
    const repo = repoStub();
    const svc = service(repo, githubStub(ghRepo()));
    const result = await svc.submit({ repoUrl: "https://github.com/Someone/Cool-Lib" });
    expect(result).toEqual({ status: "pending" });
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({
        repoFullName: "someone/cool-lib",
        slug: "cool-lib",
        status: "pending",
        source: "submission",
        stars: 42,
      }),
    );
  });

  it("409s when the repo is already listed or already submitted", async () => {
    const listed = repoStub({ getByRepoFullName: vi.fn(async () => row({ status: "approved" })) });
    await expect(
      service(listed, githubStub(ghRepo())).submit({ repoUrl: "https://github.com/a/b" }),
    ).rejects.toMatchObject({ status: 409, message: "This repository is already listed" });

    const pending = repoStub({ getByRepoFullName: vi.fn(async () => row({ status: "pending" })) });
    await expect(
      service(pending, githubStub(ghRepo())).submit({ repoUrl: "https://github.com/a/b" }),
    ).rejects.toMatchObject({ status: 409, message: "This repository has already been submitted" });
  });

  it("400s on missing, private, or forked repos", async () => {
    await expect(
      service(repoStub(), githubStub(null)).submit({ repoUrl: "https://github.com/a/b" }),
    ).rejects.toMatchObject({ status: 400, message: "Repository not found on GitHub" });
    await expect(
      service(repoStub(), githubStub(ghRepo({ isPrivate: true }))).submit({
        repoUrl: "https://github.com/a/b",
      }),
    ).rejects.toMatchObject({ status: 400 });
    await expect(
      service(repoStub(), githubStub(ghRepo({ isFork: true }))).submit({
        repoUrl: "https://github.com/a/b",
      }),
    ).rejects.toMatchObject({ status: 400 });
  });

  it("falls back to owner-suffixed slug on collision", async () => {
    const repo = repoStub({ listAllSlugs: vi.fn(async () => new Set(["cool-lib"])) });
    await service(repo, githubStub(ghRepo())).submit({ repoUrl: "https://github.com/a/b" });
    expect(repo.insert).toHaveBeenCalledWith(
      expect.objectContaining({ slug: "cool-lib-someone" }),
    );
  });
});

describe("review", () => {
  it("approve stamps approvedAt and bumps the cache version", async () => {
    const kv = memoryKV();
    const repo = repoStub({ update: vi.fn(async () => row({ status: "approved" })) });
    const svc = service(repo, githubStub(null), kv);
    await svc.review(1, { status: "approved" });
    expect(repo.update).toHaveBeenCalledWith(
      1,
      expect.objectContaining({ status: "approved", approvedAt: expect.any(Date) }),
    );
    expect(kv.store.get("projects:version")).toBe("1");
  });

  it("reject does not stamp approvedAt", async () => {
    const repo = repoStub({ update: vi.fn(async () => row({ status: "rejected" })) });
    await service(repo, githubStub(null)).review(1, { status: "rejected", reviewNotes: "spam" });
    const fields = repo.update.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(fields["approvedAt"]).toBeUndefined();
    expect(fields["reviewNotes"]).toBe("spam");
  });
});

describe("bulkReview", () => {
  it("approve stamps approvedAt once for the whole batch", async () => {
    const repo = repoStub();
    await service(repo, githubStub(null)).bulkReview({ ids: [1, 2, 3], status: "approved" });
    expect(repo.bulkUpdate).toHaveBeenCalledTimes(1);
    const [ids, fields] = repo.bulkUpdate.mock.calls[0] as [number[], Record<string, unknown>];
    expect(ids).toEqual([1, 2, 3]);
    expect(fields["status"]).toBe("approved");
    expect(fields["approvedAt"]).toBeInstanceOf(Date);
  });

  it("reject does not stamp approvedAt and carries the notes", async () => {
    const repo = repoStub();
    await service(repo, githubStub(null)).bulkReview({
      ids: [7],
      status: "rejected",
      reviewNotes: "not Algerian",
    });
    const fields = repo.bulkUpdate.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(fields["approvedAt"]).toBeUndefined();
    expect(fields["reviewNotes"]).toBe("not Algerian");
  });

  it("bumps the cache version exactly once, not once per row", async () => {
    const kv = memoryKV();
    await service(repoStub(), githubStub(null), kv).bulkReview({
      ids: [1, 2, 3, 4, 5],
      status: "approved",
    });
    expect(kv.store.get("projects:version")).toBe("1");
  });

  it("reports the rows actually written, not the ids requested", async () => {
    // An id can vanish between the admin loading the table and hitting approve.
    const repo = repoStub({ bulkUpdate: vi.fn(async () => [1, 3]) });
    const result = await service(repo, githubStub(null)).bulkReview({
      ids: [1, 2, 3],
      status: "approved",
    });
    expect(result).toEqual({ updated: 2 });
  });

  it("skips the cache bump when nothing matched", async () => {
    const kv = memoryKV();
    const repo = repoStub({ bulkUpdate: vi.fn(async () => []) });
    const result = await service(repo, githubStub(null), kv).bulkReview({
      ids: [999],
      status: "approved",
    });
    expect(result).toEqual({ updated: 0 });
    expect(kv.store.get("projects:version")).toBeUndefined();
  });
});

describe("readmeExcerpt shaping", () => {
  it("is null on the list shape but present on the detail shape", async () => {
    const withReadme = row({ readmeExcerpt: "A long README opening." });

    // List: excluded on purpose — 24 cards x ~1200 chars would bloat every
    // grid response and every KV entry with text no card renders.
    expect(toPublicProject(withReadme).readmeExcerpt).toBeNull();

    const repo = repoStub({ getBySlug: vi.fn(async () => withReadme) });
    const detail = await service(repo, githubStub(null)).detail("cool-lib");
    expect(detail.readmeExcerpt).toBe("A long README opening.");
  });
});

describe("related", () => {
  it("returns the repo's related rows for an approved project", async () => {
    const repo = repoStub({
      getBySlug: vi.fn(async () => row()),
      listRelated: vi.fn(async () => [row({ id: 2, slug: "other" })]),
    });
    const out = await service(repo, githubStub(null)).related("cool-lib");
    expect(out.map((p) => p.slug)).toEqual(["other"]);
    expect(repo.listRelated).toHaveBeenCalledWith(expect.objectContaining({ id: 1 }), 6);
  });

  it("returns empty for unknown or unapproved slugs rather than throwing", async () => {
    // The detail page renders a 404 body; a related-strip fetch must not 500.
    const missing = repoStub({ getBySlug: vi.fn(async () => undefined) });
    expect(await service(missing, githubStub(null)).related("nope")).toEqual([]);

    const pending = repoStub({ getBySlug: vi.fn(async () => row({ status: "pending" })) });
    expect(await service(pending, githubStub(null)).related("cool-lib")).toEqual([]);
  });
});

describe("bulkReviewByStars", () => {
  it("approve stamps approvedAt and passes the threshold through", async () => {
    const repo = repoStub({ reviewPendingAtLeastStars: vi.fn(async () => 994) });
    const result = await service(repo, githubStub(null)).bulkReviewByStars({
      minStars: 10,
      status: "approved",
    });
    expect(result).toEqual({ updated: 994 });
    const [minStars, fields] = repo.reviewPendingAtLeastStars.mock.calls[0] as [
      number,
      Record<string, unknown>,
    ];
    expect(minStars).toBe(10);
    expect(fields["status"]).toBe("approved");
    expect(fields["approvedAt"]).toBeInstanceOf(Date);
  });

  it("reject does not stamp approvedAt", async () => {
    const repo = repoStub({ reviewPendingAtLeastStars: vi.fn(async () => 3) });
    await service(repo, githubStub(null)).bulkReviewByStars({ minStars: 0, status: "rejected" });
    const fields = repo.reviewPendingAtLeastStars.mock.calls[0]?.[1] as Record<string, unknown>;
    expect(fields["approvedAt"]).toBeUndefined();
  });

  it("bumps the cache version once for the whole sweep", async () => {
    const kv = memoryKV();
    const repo = repoStub({ reviewPendingAtLeastStars: vi.fn(async () => 994) });
    await service(repo, githubStub(null), kv).bulkReviewByStars({
      minStars: 10,
      status: "approved",
    });
    expect(kv.store.get("projects:version")).toBe("1");
  });

  it("skips the cache bump when the threshold matches nothing", async () => {
    const kv = memoryKV();
    const result = await service(repoStub(), githubStub(null), kv).bulkReviewByStars({
      minStars: 999_999,
      status: "approved",
    });
    expect(result).toEqual({ updated: 0 });
    expect(kv.store.get("projects:version")).toBeUndefined();
  });

  it("preview does not write anything", async () => {
    const kv = memoryKV();
    const repo = repoStub({ countPendingAtLeastStars: vi.fn(async () => 42) });
    const n = await service(repo, githubStub(null), kv).previewPendingAtLeastStars(10);
    expect(n).toBe(42);
    expect(repo.reviewPendingAtLeastStars).not.toHaveBeenCalled();
    expect(kv.store.get("projects:version")).toBeUndefined();
  });
});

describe("cached reads", () => {
  it("serves featured from KV after first load and misses after invalidate", async () => {
    const kv = memoryKV();
    const repo = repoStub({ listFeatured: vi.fn(async () => [row({ isFeatured: true })]) });
    const svc = service(repo, githubStub(null), kv);

    await svc.featured();
    await svc.featured();
    expect(repo.listFeatured).toHaveBeenCalledTimes(1);

    await svc.invalidate();
    await svc.featured();
    expect(repo.listFeatured).toHaveBeenCalledTimes(2);
  });

  it("detail 404s on pending rows and caches the miss", async () => {
    const repo = repoStub({ getBySlug: vi.fn(async () => row({ status: "pending" })) });
    const svc = service(repo, githubStub(null));
    await expect(svc.detail("cool-lib")).rejects.toMatchObject({ status: 404 });
    await expect(svc.detail("cool-lib")).rejects.toMatchObject({ status: 404 });
    expect(repo.getBySlug).toHaveBeenCalledTimes(1);
  });
});

describe("isolate memo", () => {
  it("serves a repeated read without touching KV again", async () => {
    const kv = memoryKV();
    const svc = service(repoStub(), githubStub(null), kv);

    await svc.featured();
    const afterFirst = kv.gets.length;
    await svc.featured();

    expect(kv.gets.length).toBe(afterFirst);
  });

  it("reads the version key once for five concurrent reads", async () => {
    const kv = memoryKV();
    const svc = service(repoStub(), githubStub(null), kv);

    await Promise.all([
      svc.featured(),
      svc.facets(),
      svc.ownerFacets(),
      svc.topicFacets(),
      svc.sitemap(),
    ]);

    expect(versionGets(kv)).toBe(1);
  });

  it("uses the new version right after invalidate(), with no stale payload", async () => {
    const kv = memoryKV();
    const repo = repoStub({ listFeatured: vi.fn(async () => [row({ isFeatured: true })]) });
    const svc = service(repo, githubStub(null), kv);

    await svc.featured();
    expect(kv.store.has("projects:v0:featured")).toBe(true);

    await svc.invalidate();
    kv.gets.length = 0;
    await svc.featured();

    // The writer's memo was patched in place, so no version read at all, and
    // the payload came from the new version's key rather than the old memo.
    expect(versionGets(kv)).toBe(0);
    expect(kv.gets).toContain("projects:v1:featured");
    expect(kv.store.has("projects:v1:featured")).toBe(true);
    expect(repo.listFeatured).toHaveBeenCalledTimes(2);
  });

  it("re-reads the version key once the 30s memo window expires", async () => {
    vi.useFakeTimers();
    try {
      const kv = memoryKV();
      const svc = service(repoStub(), githubStub(null), kv);

      await svc.featured();
      expect(versionGets(kv)).toBe(1);

      vi.setSystemTime(Date.now() + 29_000);
      await svc.featured();
      expect(versionGets(kv)).toBe(1);

      vi.setSystemTime(Date.now() + 2_000);
      await svc.featured();
      expect(versionGets(kv)).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("drops the oldest-inserted entry once the memo is at its cap", async () => {
    const kv = memoryKV();
    const svc = service(repoStub(), githubStub(null), kv);

    // `feed:{limit}` is one of the unbounded suffixes, so 201 distinct limits
    // fill the memo and push it one past PAYLOAD_MEMO_MAX.
    for (let limit = 1; limit <= 201; limit++) await svc.feed(limit);

    kv.gets.length = 0;
    await svc.feed(200);
    expect(kv.gets).toEqual([]);
    await svc.feed(1);
    expect(kv.gets).toContain("projects:v0:feed:1");
  });

  it("keeps a refreshed key longer than an older untouched one", async () => {
    vi.useFakeTimers();
    try {
      const kv = memoryKV();
      const svc = service(repoStub(), githubStub(null), kv);

      for (let limit = 1; limit <= 200; limit++) await svc.feed(limit);

      // Past the payload window, so this read re-inserts instead of serving the
      // memo, which moves feed:1 to the back of the eviction order.
      vi.setSystemTime(Date.now() + 61_000);
      await svc.feed(1);

      // One more distinct key takes the map over the cap. The oldest entry is
      // now feed:2, not the just-refreshed feed:1.
      await svc.feed(201);

      kv.gets.length = 0;
      await svc.feed(1);
      expect(kv.gets).not.toContain("projects:v0:feed:1");
      await svc.feed(2);
      expect(kv.gets).toContain("projects:v0:feed:2");
    } finally {
      vi.useRealTimers();
    }
  });
});
