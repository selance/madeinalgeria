import { and, asc, count, desc, eq, inArray, like, or, sql, type SQL } from "drizzle-orm";
import { schema, type DbCore } from "@mia/db-core";
import { chunkedIn } from "@mia/core";
import type {
  ListAdminProjectsQuery,
  ListProjectsQuery,
  ProjectLanguageFacet,
  ProjectOwnerFacet,
} from "@mia/contracts";

/**
 * The ONLY file in this module that touches @mia/db-core. Lists are offset +
 * total count (numbered pagination on both the public site and admin); the
 * dataset is a directory of hundreds of rows, so counts are cheap and every
 * (status, filter) pairing is covered by a composite index.
 */

export type ProjectRow = typeof schema.projects.$inferSelect;
export type NewProjectRow = typeof schema.projects.$inferInsert;

const p = () => schema.projects;

function publicSearch(q: string): SQL | undefined {
  const needle = `%${q.toLowerCase()}%`;
  return or(
    like(schema.projects.repoFullName, needle),
    like(schema.projects.name, needle),
    like(schema.projects.description, needle),
  );
}

function orderFor(sort: ListProjectsQuery["sort"]): SQL[] {
  switch (sort) {
    case "recent":
      return [desc(schema.projects.repoPushedAt), desc(schema.projects.id)];
    case "name":
      return [asc(schema.projects.name), asc(schema.projects.id)];
    case "new":
      // "Recently added to the directory": approvedAt leads (nulls sort last in
      // DESC), createdAt breaks ties for older rows that predate approvedAt.
      return [
        desc(schema.projects.approvedAt),
        desc(schema.projects.createdAt),
        desc(schema.projects.id),
      ];
    case "stars":
      return [desc(schema.projects.stars), desc(schema.projects.id)];
  }
}

export class ProjectsRepo {
  constructor(private db: DbCore) {}

  // ── Public reads (approved only) ──────────────────────────────────────
  async listPublic(query: ListProjectsQuery): Promise<{ items: ProjectRow[]; totalCount: number }> {
    const conditions: SQL[] = [eq(p().status, "approved")];
    if (query.q) {
      const search = publicSearch(query.q);
      if (search) conditions.push(search);
    }
    if (query.language) conditions.push(eq(p().primaryLanguage, query.language));
    if (query.categoryId !== undefined) conditions.push(eq(p().categoryId, query.categoryId));
    if (query.owner) conditions.push(eq(p().ownerLogin, query.owner));
    // topics is a JSON string array; match the quoted token so "cli" doesn't
    // also hit "client". Precise json_each filtering is a later optimization.
    if (query.topic) conditions.push(like(p().topics, `%"${query.topic}"%`));
    const where = and(...conditions);

    const [items, [total]] = await Promise.all([
      this.db
        .select()
        .from(p())
        .where(where)
        .orderBy(...orderFor(query.sort))
        .limit(query.limit)
        .offset((query.page - 1) * query.limit)
        .all(),
      this.db.select({ n: count() }).from(p()).where(where).all(),
    ]);
    return { items, totalCount: total?.n ?? 0 };
  }

  async listFeatured(limit: number): Promise<ProjectRow[]> {
    return this.db
      .select()
      .from(p())
      .where(and(eq(p().status, "approved"), eq(p().isFeatured, true)))
      .orderBy(desc(p().stars), desc(p().id))
      .limit(limit)
      .all();
  }

  /** Distinct primary languages of approved projects, most common first. */
  async languageFacets(): Promise<ProjectLanguageFacet[]> {
    const rows = await this.db
      .select({ name: p().primaryLanguage, count: count() })
      .from(p())
      .where(eq(p().status, "approved"))
      .groupBy(p().primaryLanguage)
      .orderBy(desc(count()))
      .all();
    return rows.filter((r): r is { name: string; count: number } => r.name !== null);
  }

  async getBySlug(slug: string): Promise<ProjectRow | undefined> {
    return this.db.select().from(p()).where(eq(p().slug, slug)).get();
  }

  async listApprovedSlugs(): Promise<string[]> {
    const rows = await this.db
      .select({ slug: p().slug })
      .from(p())
      .where(eq(p().status, "approved"))
      .all();
    return rows.map((r) => r.slug);
  }

  /** Every approved slug + its freshest timestamp, for <lastmod> in the sitemap. */
  async listApprovedForSitemap(): Promise<
    { slug: string; repoPushedAt: Date | null; updatedAt: Date; descriptionAr: string | null }[]
  > {
    return this.db
      .select({
        slug: p().slug,
        repoPushedAt: p().repoPushedAt,
        updatedAt: p().updatedAt,
        descriptionAr: p().descriptionAr,
      })
      .from(p())
      .where(eq(p().status, "approved"))
      .orderBy(desc(p().stars), desc(p().id))
      .all();
  }

  /** Newest approved rows first, for the RSS feed and the "recently added" page. */
  async listRecentApproved(limit: number): Promise<ProjectRow[]> {
    return this.db
      .select()
      .from(p())
      .where(eq(p().status, "approved"))
      .orderBy(...orderFor("new"))
      .limit(limit)
      .all();
  }

  /** Distinct owners of approved projects (avatar + count), most projects first. */
  async ownerFacets(): Promise<ProjectOwnerFacet[]> {
    return this.db
      .select({
        login: p().ownerLogin,
        avatarUrl: sql<string | null>`max(${p().ownerAvatarUrl})`,
        count: count(),
      })
      .from(p())
      .where(eq(p().status, "approved"))
      .groupBy(p().ownerLogin)
      .orderBy(desc(count()), asc(p().ownerLogin))
      .all();
  }

  /**
   * Top owners by total stars across their approved projects.
   *
   * `ownerFacets` ranks by project count, which rewards volume; this ranks by
   * the reach those projects actually have, which is what the homepage wall
   * is about. Grouped on the (status, owner_login) composite index.
   */
  async topOwnersByStars(limit: number): Promise<
    { login: string; avatarUrl: string | null; totalStars: number; projectCount: number }[]
  > {
    return this.db
      .select({
        login: p().ownerLogin,
        avatarUrl: sql<string | null>`max(${p().ownerAvatarUrl})`,
        totalStars: sql<number>`COALESCE(SUM(${p().stars}), 0)`,
        projectCount: count(),
      })
      .from(p())
      .where(eq(p().status, "approved"))
      .groupBy(p().ownerLogin)
      .orderBy(desc(sql`COALESCE(SUM(${p().stars}), 0)`), asc(p().ownerLogin))
      .limit(limit)
      .all();
  }

  /** All approved rows' topics arrays — the service tallies them into facets. */
  async listApprovedTopics(): Promise<string[][]> {
    const rows = await this.db
      .select({ topics: p().topics })
      .from(p())
      .where(eq(p().status, "approved"))
      .all();
    return rows.map((r) => r.topics ?? []);
  }

  // ── Submission path ───────────────────────────────────────────────────
  async getByRepoFullName(repoFullName: string): Promise<ProjectRow | undefined> {
    return this.db.select().from(p()).where(eq(p().repoFullName, repoFullName)).get();
  }

  /** All slugs (any status) — the collision set for new-slug generation. */
  async listAllSlugs(): Promise<Set<string>> {
    const rows = await this.db.select({ slug: p().slug }).from(p()).all();
    return new Set(rows.map((r) => r.slug));
  }

  async insert(input: NewProjectRow): Promise<ProjectRow> {
    const [row] = await this.db.insert(p()).values(input).returning();
    if (!row) throw new Error("insert returned no row");
    return row;
  }

  // ── Admin ─────────────────────────────────────────────────────────────
  async listAdmin(
    query: ListAdminProjectsQuery,
  ): Promise<{ items: ProjectRow[]; totalCount: number }> {
    const conditions: SQL[] = [];
    if (query.status) conditions.push(eq(p().status, query.status));
    if (query.q) {
      const needle = `%${query.q.toLowerCase()}%`;
      const search = or(
        like(p().repoFullName, needle),
        like(p().name, needle),
        like(p().ownerLogin, needle),
      );
      if (search) conditions.push(search);
    }
    const where = conditions.length > 0 ? and(...conditions) : undefined;

    const [items, [total]] = await Promise.all([
      this.db
        .select()
        .from(p())
        .where(where)
        .orderBy(desc(p().createdAt), desc(p().id))
        .limit(query.limit)
        .offset((query.page - 1) * query.limit)
        .all(),
      this.db.select({ n: count() }).from(p()).where(where).all(),
    ]);
    return { items, totalCount: total?.n ?? 0 };
  }

  async countsByStatus(): Promise<Record<string, number>> {
    const rows = await this.db
      .select({ status: p().status, n: count() })
      .from(p())
      .groupBy(p().status)
      .all();
    return Object.fromEntries(rows.map((r) => [r.status, r.n]));
  }

  async getById(id: number): Promise<ProjectRow | undefined> {
    return this.db.select().from(p()).where(eq(p().id, id)).get();
  }

  async update(id: number, fields: Partial<NewProjectRow>): Promise<ProjectRow | undefined> {
    const [row] = await this.db
      .update(p())
      .set({ ...fields, updatedAt: new Date() })
      .where(eq(p().id, id))
      .returning();
    return row;
  }

  /**
   * Apply the same field set to many rows, returning the ids actually written.
   *
   * Batched at 80 ids rather than the 90 default: the SET clause contributes
   * its own bound params (status, reviewNotes, approvedAt, updatedAt) on top of
   * the ids, and 90 + 4 would sit uncomfortably close to D1's 100-param ceiling.
   *
   * Ids that don't exist simply don't come back, so the caller can report the
   * real write count instead of assuming every requested id matched.
   */
  async bulkUpdate(ids: readonly number[], fields: Partial<NewProjectRow>): Promise<number[]> {
    const rows = await chunkedIn(
      ids,
      (idsChunk) =>
        this.db
          .update(p())
          .set({ ...fields, updatedAt: new Date() })
          .where(inArray(p().id, idsChunk))
          .returning({ id: p().id }),
      80,
    );
    return rows.map((r) => r.id);
  }

  /**
   * Approved projects related to `row`, best match first.
   *
   * Relatedness is scored in SQL rather than by a similarity service: same
   * owner outranks same category, which outranks same language. Topics are a
   * JSON column so they can't be joined on, but owner/category/language are all
   * covered by the existing (status, x) composite indexes, so this stays keyed.
   *
   * Each detail page gaining a handful of contextual links is also what stops
   * the directory being a flat hub-and-spoke graph for a crawler.
   */
  async listRelated(row: ProjectRow, limit: number): Promise<ProjectRow[]> {
    return this.db
      .select()
      .from(p())
      .where(
        and(
          eq(p().status, "approved"),
          sql`${p().id} <> ${row.id}`,
          or(
            eq(p().ownerLogin, row.ownerLogin),
            row.categoryId !== null ? eq(p().categoryId, row.categoryId) : sql`0`,
            row.primaryLanguage !== null ? eq(p().primaryLanguage, row.primaryLanguage) : sql`0`,
          ),
        ),
      )
      .orderBy(
        // Same owner first, then same category, then same language; stars break ties.
        sql`CASE WHEN ${p().ownerLogin} = ${row.ownerLogin} THEN 0
                 WHEN ${p().categoryId} IS NOT NULL AND ${p().categoryId} = ${row.categoryId} THEN 1
                 ELSE 2 END`,
        desc(p().stars),
      )
      .limit(limit)
      .all();
  }

  /**
   * Aggregate profile for one repo owner, computed entirely from columns we
   * already store — no new data source.
   *
   * A developer hub was an avatar plus a card grid, so 240+ of them were
   * near-identical boilerplate. These figures are what makes each one a page
   * worth indexing, and what a recruiter actually reads. Keyed by the existing
   * (status, owner_login) composite index.
   */
  async ownerStats(login: string): Promise<{
    projectCount: number;
    totalStars: number;
    totalForks: number;
    firstPublished: Date | null;
    lastActive: Date | null;
    languages: { name: string; count: number }[];
  }> {
    const totals = await this.db
      .select({
        projectCount: count(),
        totalStars: sql<number>`COALESCE(SUM(${p().stars}), 0)`,
        totalForks: sql<number>`COALESCE(SUM(${p().forks}), 0)`,
        firstPublished: sql<number | null>`MIN(${p().repoCreatedAt})`,
        lastActive: sql<number | null>`MAX(${p().repoPushedAt})`,
      })
      .from(p())
      .where(and(eq(p().status, "approved"), eq(p().ownerLogin, login)))
      .get();

    const languages = await this.db
      .select({ name: p().primaryLanguage, count: count() })
      .from(p())
      .where(
        and(
          eq(p().status, "approved"),
          eq(p().ownerLogin, login),
          sql`${p().primaryLanguage} IS NOT NULL`,
        ),
      )
      .groupBy(p().primaryLanguage)
      .orderBy(desc(count()))
      .all();

    return {
      projectCount: totals?.projectCount ?? 0,
      totalStars: Number(totals?.totalStars ?? 0),
      totalForks: Number(totals?.totalForks ?? 0),
      // Drizzle hands back raw unix seconds for aggregates over a timestamp
      // column, so these two are converted here rather than by the mapper.
      firstPublished: totals?.firstPublished ? new Date(totals.firstPublished * 1000) : null,
      lastActive: totals?.lastActive ? new Date(totals.lastActive * 1000) : null,
      languages: languages.filter((l): l is { name: string; count: number } => l.name !== null),
    };
  }

  /** How many PENDING projects sit at or above `minStars`. Powers the preview. */
  async countPendingAtLeastStars(minStars: number): Promise<number> {
    const row = await this.db
      .select({ n: count() })
      .from(p())
      .where(and(eq(p().status, "pending"), sql`${p().stars} >= ${minStars}`))
      .get();
    return row?.n ?? 0;
  }

  /**
   * Review every pending project at or above a star count, in ONE statement.
   *
   * Deliberately scoped to `status = 'pending'`: a threshold sweep must never
   * touch a row someone already reviewed, otherwise re-running it would revert
   * a manual rejection. No chunking is needed because the ids never leave the
   * database — this is a filtered UPDATE, not an `IN (...)` list, so D1's
   * 100-param limit is not in play.
   */
  async reviewPendingAtLeastStars(
    minStars: number,
    fields: Partial<NewProjectRow>,
  ): Promise<number> {
    const matched = await this.countPendingAtLeastStars(minStars);
    if (matched === 0) return 0;
    await this.db
      .update(p())
      .set({ ...fields, updatedAt: new Date() })
      .where(and(eq(p().status, "pending"), sql`${p().stars} >= ${minStars}`))
      .run();
    return matched;
  }
}
