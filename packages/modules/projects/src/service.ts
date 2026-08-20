import { AppError, slugify, slugifyUnique } from "@mia/core";
import type {
  GitHubClient,
  GitHubRepoData,
  ListAdminProjectsQuery,
  ListProjectsQuery,
  OffsetPagination,
  ProjectLanguageFacet,
  ProjectOwnerFacet,
  ProjectOwnerStats,
  ProjectTopOwner,
  ProjectTopicFacet,
  PublicProject,
  BulkReviewByStars,
  BulkReviewProjects,
  ReviewProject,
  SitemapEntry,
  SubmitProject,
  UpdateProject,
} from "@mia/contracts";
import type { ProjectRow, ProjectsRepo } from "./repo";

/**
 * Directory reads + the anonymous submission flow. Hot public reads (featured
 * grid, slug details, language facets) sit behind the same versioned-KV cache
 * idiom as the reference module; parameterized list queries go straight to D1
 * where composite indexes cover them. Admin writes bump the version key.
 */

const CACHE_TTL_SECONDS = 24 * 60 * 60;
const VERSION_KEY = "projects:version";
const FEATURED_LIMIT = 6;
/** A repo pushed to within this window renders the "active" badge. */
const ACTIVE_WINDOW_MS = 365 * 24 * 60 * 60 * 1000;

/**
 * How long an isolate may reuse the version key it already read.
 *
 * Every `cached()` call cost TWO KV reads, one for `projects:version` and one
 * for the payload, and a single project page fires several of them, so the
 * version key alone was a large share of all KV reads. It is a monotonic
 * counter that only an admin write moves.
 *
 * 30s is safe by construction: KV is eventually consistent with a propagation
 * window of up to ~60s, so a reader in another PoP could already be that far
 * behind a bump. This memo is strictly smaller than the staleness the storage
 * layer already permits, so it adds no new staleness class. The one isolate
 * that MUST see its own bump right away is the writer, and `invalidate()`
 * patches the memo in place.
 */
const VERSION_MEMO_MS = 30_000;

/**
 * Isolate-local memo on top of the KV payload cache.
 *
 * The version memo removes one of the two KV reads per `cached()` call; this
 * removes the other for a repeated key, and a detail render asks for the same
 * `detail:{slug}` payload more than once.
 *
 * The memo key carries the VERSION, so an admin write invalidates it for free:
 * the version moves, the key no longer matches, and the next read goes to KV.
 * That is why it may outlive the version memo, the only staleness it can add
 * is the version memo's own window.
 */
const PAYLOAD_MEMO_MS = 60_000;

/**
 * Project cache suffixes are unbounded (`detail:{slug}`, `owner-stats:{login}`,
 * `related:{slug}:{limit}`, `feed:{limit}`), unlike reference's fixed handful of
 * entities, so the memo is a bounded window: at the cap the oldest-inserted
 * entry is dropped. A Map iterates in insertion order, so the first key is that
 * entry.
 */
const PAYLOAD_MEMO_MAX = 200;

export interface ProjectsKV {
  get(key: string): Promise<string | null>;
  put(key: string, value: string, options?: { expirationTtl?: number }): Promise<void>;
}

export function toPublicProject(row: ProjectRow, now: Date = new Date()): PublicProject {
  return {
    id: row.id,
    slug: row.slug,
    repoFullName: row.repoFullName,
    name: row.name,
    description: row.description,
    descriptionAr: row.descriptionAr,
    // Deliberately null on the LIST shape: the excerpt runs to ~1200 chars and
    // 24 of them per page would add ~30 KB to every card grid and every KV
    // cache entry, for text no card renders. `toPublicProjectDetail` adds it.
    readmeExcerpt: null,
    htmlUrl: row.htmlUrl,
    homepage: row.homepage,
    stars: row.stars,
    forks: row.forks,
    primaryLanguage: row.primaryLanguage,
    topics: row.topics ?? [],
    license: row.license,
    isArchived: row.isArchived,
    isActive:
      row.repoPushedAt !== null && now.getTime() - row.repoPushedAt.getTime() < ACTIVE_WINDOW_MS,
    ownerLogin: row.ownerLogin,
    ownerAvatarUrl: row.ownerAvatarUrl,
    ownerType: row.ownerType,
    categoryId: row.categoryId,
    isFeatured: row.isFeatured,
    repoCreatedAt: row.repoCreatedAt?.toISOString() ?? null,
    repoPushedAt: row.repoPushedAt?.toISOString() ?? null,
  };
}

/** Detail shape: the list shape plus the README excerpt the page renders. */
export function toPublicProjectDetail(row: ProjectRow, now: Date = new Date()): PublicProject {
  return { ...toPublicProject(row, now), readmeExcerpt: row.readmeExcerpt };
}

function paginationFor(page: number, limit: number, totalCount: number): OffsetPagination {
  return {
    page,
    limit,
    total_count: totalCount,
    total_pages: Math.max(1, Math.ceil(totalCount / limit)),
  };
}

/** "https://github.com/Owner/Repo/" → "owner/repo". Caller validated the shape. */
export function repoFullNameFromUrl(repoUrl: string): string {
  const path = new URL(repoUrl).pathname.replace(/^\/+|\/+$/g, "");
  return path.toLowerCase();
}

export class ProjectsService {
  /** Isolate-lifetime memo of the version key (see VERSION_MEMO_MS). */
  private versionMemo: { value: number; at: number } | null = null;
  /** In-flight version read, shared by every caller that arrives during it. */
  private versionInflight: Promise<number> | null = null;
  /** Bumped by `invalidate()`: a read that started before the bump must not
   * overwrite the writer's memo when it lands. */
  private versionEpoch = 0;
  /** Version-keyed payload memo, capped at PAYLOAD_MEMO_MAX entries. */
  private payloadMemo = new Map<string, { value: unknown; at: number }>();

  constructor(
    private repo: ProjectsRepo,
    private kv: ProjectsKV,
    private github: GitHubClient,
  ) {}

  // ── Public reads ──────────────────────────────────────────────────────
  async list(
    query: ListProjectsQuery,
  ): Promise<{ items: PublicProject[]; pagination: OffsetPagination }> {
    const { items, totalCount } = await this.repo.listPublic(query);
    return {
      items: items.map((row) => toPublicProject(row)),
      pagination: paginationFor(query.page, query.limit, totalCount),
    };
  }

  featured(): Promise<PublicProject[]> {
    return this.cached("featured", async () =>
      (await this.repo.listFeatured(FEATURED_LIMIT)).map((row) => toPublicProject(row)),
    );
  }

  facets(): Promise<ProjectLanguageFacet[]> {
    return this.cached("facets", () => this.repo.languageFacets());
  }

  ownerFacets(): Promise<ProjectOwnerFacet[]> {
    return this.cached("facets:owners", () => this.repo.ownerFacets());
  }

  /** Topic facets, tallied from the approved rows' JSON arrays, most common first. */
  topicFacets(): Promise<ProjectTopicFacet[]> {
    return this.cached("facets:topics", async () => {
      const counts = new Map<string, number>();
      for (const topics of await this.repo.listApprovedTopics()) {
        for (const topic of topics) counts.set(topic, (counts.get(topic) ?? 0) + 1);
      }
      return [...counts.entries()]
        .map(([topic, count]) => ({ topic, count }))
        .sort((a, b) => b.count - a.count || a.topic.localeCompare(b.topic));
    });
  }

  /** Every approved slug + ISO lastmod, for the XML sitemap. */
  sitemap(): Promise<SitemapEntry[]> {
    return this.cached("sitemap", async () =>
      (await this.repo.listApprovedForSitemap()).map((r) => ({
        slug: r.slug,
        lastmod: (r.repoPushedAt ?? r.updatedAt).toISOString(),
        hasAr: Boolean(r.descriptionAr),
      })),
    );
  }

  /** Newest approved projects, for the RSS feed and the "recently added" page. */
  feed(limit: number): Promise<PublicProject[]> {
    return this.cached(`feed:${limit}`, async () =>
      (await this.repo.listRecentApproved(limit)).map((row) => toPublicProject(row)),
    );
  }

  async detail(slug: string): Promise<PublicProject> {
    const project = await this.cached(`detail:${slug}`, async () => {
      const row = await this.repo.getBySlug(slug);
      // Cache the miss sentinel too — pending/rejected/unknown all read as 404.
      return row && row.status === "approved" ? toPublicProjectDetail(row) : null;
    });
    if (!project) throw AppError.notFound("Project not found");
    return project;
  }

  /** Developers ranked by total stars — the homepage wall. */
  topOwners(limit: number): Promise<ProjectTopOwner[]> {
    return this.cached(`top-owners:${limit}`, () => this.repo.topOwnersByStars(limit));
  }

  /** Aggregate stats for a developer hub, so the page has content of its own. */
  ownerStats(login: string): Promise<ProjectOwnerStats> {
    return this.cached(`owner-stats:${login}`, async () => {
      const s = await this.repo.ownerStats(login);
      return {
        ...s,
        firstPublished: s.firstPublished?.toISOString() ?? null,
        lastActive: s.lastActive?.toISOString() ?? null,
      };
    });
  }

  /** Contextual links for a detail page. Cached alongside the detail itself. */
  async related(slug: string, limit = 6): Promise<PublicProject[]> {
    return (
      (await this.cached(`related:${slug}:${limit}`, async () => {
        const row = await this.repo.getBySlug(slug);
        if (!row || row.status !== "approved") return null;
        return (await this.repo.listRelated(row, limit)).map((r) => toPublicProject(r));
      })) ?? []
    );
  }

  listApprovedSlugs(): Promise<string[]> {
    return this.repo.listApprovedSlugs();
  }

  // ── Anonymous submission ──────────────────────────────────────────────
  async submit(input: SubmitProject): Promise<{ status: "pending" }> {
    const fullName = repoFullNameFromUrl(input.repoUrl);

    const existing = await this.repo.getByRepoFullName(fullName);
    if (existing) {
      throw AppError.conflict(
        existing.status === "approved"
          ? "This repository is already listed"
          : "This repository has already been submitted",
      );
    }

    const repo = await this.github.getRepo(fullName);
    if (!repo) throw AppError.badRequest("Repository not found on GitHub");
    if (repo.isPrivate) throw AppError.badRequest("Repository must be public");
    if (repo.isFork) throw AppError.badRequest("Forked repositories are not eligible");

    const slug = await this.uniqueSlug(repo.name, repo.ownerLogin);
    const now = new Date();
    await this.repo.insert({
      ...githubFields(repo),
      slug,
      repoFullName: fullName,
      status: "pending",
      source: "submission",
      submitterEmail: input.email ?? null,
      submissionNotes: input.notes ?? null,
      syncedAt: now,
      createdAt: now,
      updatedAt: now,
    });
    return { status: "pending" };
  }

  private async uniqueSlug(name: string, ownerLogin: string): Promise<string> {
    const taken = await this.repo.listAllSlugs();
    const base = slugify(name) || "project";
    if (!taken.has(base)) return base;
    const withOwner = slugify(`${name}-${ownerLogin}`);
    if (withOwner && !taken.has(withOwner)) return withOwner;
    return slugifyUnique(name);
  }

  // ── Admin ─────────────────────────────────────────────────────────────
  async listAdmin(
    query: ListAdminProjectsQuery,
  ): Promise<{ items: ProjectRow[]; pagination: OffsetPagination }> {
    const { items, totalCount } = await this.repo.listAdmin(query);
    return { items, pagination: paginationFor(query.page, query.limit, totalCount) };
  }

  async counts(): Promise<{ pending: number; approved: number; rejected: number }> {
    const counts = await this.repo.countsByStatus();
    return {
      pending: counts["pending"] ?? 0,
      approved: counts["approved"] ?? 0,
      rejected: counts["rejected"] ?? 0,
    };
  }

  async update(id: number, input: UpdateProject): Promise<ProjectRow> {
    const row = await this.repo.update(id, input);
    if (!row) throw AppError.notFound("Project not found");
    await this.invalidate();
    return row;
  }

  async review(id: number, input: ReviewProject): Promise<ProjectRow> {
    const row = await this.repo.update(id, {
      status: input.status,
      reviewNotes: input.reviewNotes ?? null,
      ...(input.status === "approved" ? { approvedAt: new Date() } : {}),
    });
    if (!row) throw AppError.notFound("Project not found");
    await this.invalidate();
    return row;
  }

  /**
   * Review many projects at once — the only practical way to clear a discovery
   * backlog, where thousands of rows land as `pending` and one-at-a-time review
   * is the bottleneck.
   *
   * Takes explicit ids, never a filter: the admin has to have seen the rows in
   * the table before approving them, which is what keeps "human review before
   * listing" true. The cache is invalidated ONCE for the whole batch rather
   * than per row.
   */
  async bulkReview(input: BulkReviewProjects): Promise<{ updated: number }> {
    const updatedIds = await this.repo.bulkUpdate(input.ids, {
      status: input.status,
      reviewNotes: input.reviewNotes ?? null,
      ...(input.status === "approved" ? { approvedAt: new Date() } : {}),
    });
    if (updatedIds.length > 0) await this.invalidate();
    return { updated: updatedIds.length };
  }

  /** How many pending projects a threshold sweep would touch right now. */
  previewPendingAtLeastStars(minStars: number): Promise<number> {
    return this.repo.countPendingAtLeastStars(minStars);
  }

  /**
   * Threshold review — the practical way to clear thousands of pending rows.
   * Only ever moves rows out of `pending`, so re-running it cannot undo an
   * earlier manual decision.
   */
  async bulkReviewByStars(input: BulkReviewByStars): Promise<{ updated: number }> {
    const updated = await this.repo.reviewPendingAtLeastStars(input.minStars, {
      status: input.status,
      ...(input.status === "approved" ? { approvedAt: new Date() } : {}),
    });
    if (updated > 0) await this.invalidate();
    return { updated };
  }

  /** Re-sync GitHub metadata into the row (manual admin action). */
  async refresh(id: number): Promise<ProjectRow> {
    const existing = await this.repo.getById(id);
    if (!existing) throw AppError.notFound("Project not found");
    const repo = await this.github.getRepo(existing.repoFullName);
    if (!repo) throw AppError.notFound("Repository no longer exists on GitHub");
    const row = await this.repo.update(id, { ...githubFields(repo), syncedAt: new Date() });
    if (!row) throw AppError.notFound("Project not found");
    await this.invalidate();
    return row;
  }

  /** Called by every admin write. Public exactly so admin-router can use it. */
  async invalidate(): Promise<void> {
    const version = await this.currentVersion();
    const next = version + 1;
    await this.kv.put(VERSION_KEY, String(next));
    // Keep this isolate exactly consistent with the write it just made,
    // otherwise the memo would serve the pre-bump version for its whole window
    // and the writer would read its own stale cache. Dropping the in-flight
    // read matters for the same reason: awaiting it would hand the writer the
    // value from before its own bump. Every payload memo entry is keyed on the
    // old version, so clearing them costs nothing and keeps the map bounded.
    this.versionEpoch += 1;
    this.versionInflight = null;
    this.versionMemo = { value: next, at: Date.now() };
    this.payloadMemo.clear();
  }

  // ── Cache plumbing (reference-module idiom) ───────────────────────────
  private currentVersion(): Promise<number> {
    const now = Date.now();
    if (this.versionMemo && now - this.versionMemo.at < VERSION_MEMO_MS) {
      return Promise.resolve(this.versionMemo.value);
    }
    // Single flight: the memo is only written after the await, so N `cached()`
    // calls started together (a Promise.all on one page) would each miss it and
    // read the same counter. They share this promise instead.
    this.versionInflight ??= this.loadVersion();
    return this.versionInflight;
  }

  private async loadVersion(): Promise<number> {
    const epoch = this.versionEpoch;
    try {
      const raw = await this.kv.get(VERSION_KEY);
      const version = raw === null ? 0 : Number(raw);
      const value = Number.isFinite(version) ? version : 0;
      // A bump that landed while this read was in flight already wrote a newer
      // memo, so leave it alone.
      if (this.versionEpoch === epoch) this.versionMemo = { value, at: Date.now() };
      return value;
    } finally {
      if (this.versionEpoch === epoch) this.versionInflight = null;
    }
  }

  private async cached<T>(entity: string, load: () => Promise<T>): Promise<T> {
    let key: string | undefined;
    let memoKey: string | undefined;
    try {
      const version = await this.currentVersion();
      key = `projects:v${version}:${entity}`;
      memoKey = `v${version}:${entity}`;
      const memo = this.payloadMemo.get(memoKey);
      if (memo && Date.now() - memo.at < PAYLOAD_MEMO_MS) return memo.value as T;
      const hit = await this.kv.get(key);
      if (hit !== null) {
        const parsed = JSON.parse(hit) as T;
        this.remember(memoKey, parsed);
        return parsed;
      }
    } catch (error) {
      // Cache read problems must never take reads down — fall through to D1.
      console.error(`Projects cache read failed for ${entity}:`, error);
    }

    const fresh = await load();
    if (key !== undefined && memoKey !== undefined) {
      this.remember(memoKey, fresh);
      try {
        await this.kv.put(key, JSON.stringify(fresh), { expirationTtl: CACHE_TTL_SECONDS });
      } catch (error) {
        console.error(`Projects cache write failed for ${entity}:`, error);
      }
    }
    return fresh;
  }

  /** Store a parsed payload, evicting the oldest-inserted entry at the cap. */
  private remember(memoKey: string, value: unknown): void {
    // Re-insert rather than overwrite: a Map keeps its original position on a
    // plain `set`, so a hot key refreshed every minute would keep drifting to
    // the front of the eviction order and be dropped by a burst of cold ones.
    if (this.payloadMemo.delete(memoKey) === false && this.payloadMemo.size >= PAYLOAD_MEMO_MAX) {
      const oldest = this.payloadMemo.keys().next().value;
      if (oldest !== undefined) this.payloadMemo.delete(oldest);
    }
    this.payloadMemo.set(memoKey, { value, at: Date.now() });
  }
}

/** The GitHub-owned columns — shared by submit and refresh. */
function githubFields(repo: GitHubRepoData) {
  return {
    name: repo.name,
    description: repo.description,
    htmlUrl: repo.htmlUrl,
    homepage: repo.homepage,
    stars: repo.stars,
    forks: repo.forks,
    primaryLanguage: repo.language,
    topics: repo.topics,
    license: repo.license,
    isArchived: repo.isArchived,
    ownerLogin: repo.ownerLogin,
    ownerAvatarUrl: repo.ownerAvatarUrl,
    ownerType: repo.ownerType,
    repoCreatedAt: new Date(repo.createdAt),
    repoPushedAt: repo.pushedAt ? new Date(repo.pushedAt) : null,
  };
}
