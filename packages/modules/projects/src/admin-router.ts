import { Hono, type Context } from "hono";
import { z } from "zod";
import { AppError } from "@mia/core";
import {
  bulkReviewByStarsSchema,
  bulkReviewProjectsSchema,
  listAdminProjectsQuerySchema,
  reviewPreviewQuerySchema,
  reviewProjectSchema,
  updateProjectSchema,
} from "@mia/contracts";
import type { ProjectsService } from "./service";

/**
 * Admin review + editorial surface — mounted ONLY by apps/admin-api, behind
 * requireAdmin. Every write invalidates the KV cache (version bump inside the
 * service methods).
 */

export interface ProjectsAdminDeps {
  getService: (c: Context) => ProjectsService;
}

const idParam = z.coerce.number().int().positive();

function parseId(c: Context): number {
  const parsed = idParam.safeParse(c.req.param("id"));
  if (!parsed.success) throw AppError.badRequest("id must be a positive integer");
  return parsed.data;
}

async function parseBody<T>(c: Context, schema: z.ZodType<T>): Promise<T> {
  const json = await c.req.json().catch(() => {
    throw AppError.badRequest("Invalid JSON body");
  });
  const parsed = schema.safeParse(json);
  if (!parsed.success) throw AppError.badRequest("Validation failed", parsed.error.issues);
  return parsed.data;
}

export function createProjectsAdminRouter({ getService }: ProjectsAdminDeps) {
  const router = new Hono();

  router.get("/", async (c) => {
    const parsed = listAdminProjectsQuerySchema.safeParse(c.req.query());
    if (!parsed.success) throw AppError.badRequest("Validation failed", parsed.error.issues);
    return c.json({ data: await getService(c).listAdmin(parsed.data) });
  });

  router.get("/counts", async (c) => c.json({ data: await getService(c).counts() }));

  // Literal route, declared before the /:id family so it can never be captured
  // as an id. Returns the number of rows actually written, which is <= ids.length
  // when an id has since been deleted.
  router.post("/bulk-review", async (c) => {
    const input = await parseBody(c, bulkReviewProjectsSchema);
    return c.json({ data: await getService(c).bulkReview(input) });
  });

  // How many pending rows a threshold sweep would touch. Read-only, so the
  // admin sees the blast radius before confirming it.
  router.get("/review-preview", async (c) => {
    const parsed = reviewPreviewQuerySchema.safeParse(c.req.query());
    if (!parsed.success) throw AppError.badRequest("Validation failed", parsed.error.issues);
    const count = await getService(c).previewPendingAtLeastStars(parsed.data.minStars);
    return c.json({ data: { count } });
  });

  /**
   * Force a cache-version bump.
   *
   * Every write that goes THROUGH the service invalidates automatically, but
   * the discovery seed is applied with `wrangler d1 execute`, straight to D1.
   * That path can't bump the version, so the KV cache keeps serving payloads
   * serialized before the new columns existed — which is exactly how a freshly
   * seeded readme_excerpt stayed invisible on the live site. Call this after
   * any out-of-band SQL.
   */
  router.post("/cache/invalidate", async (c) => {
    await getService(c).invalidate();
    return c.json({ data: { invalidated: true } });
  });

  router.post("/bulk-review-by-stars", async (c) => {
    const input = await parseBody(c, bulkReviewByStarsSchema);
    return c.json({ data: await getService(c).bulkReviewByStars(input) });
  });

  router.patch("/:id", async (c) => {
    const input = await parseBody(c, updateProjectSchema);
    return c.json({ data: await getService(c).update(parseId(c), input) });
  });

  router.post("/:id/review", async (c) => {
    const input = await parseBody(c, reviewProjectSchema);
    return c.json({ data: await getService(c).review(parseId(c), input) });
  });

  router.post("/:id/refresh", async (c) =>
    c.json({ data: await getService(c).refresh(parseId(c)) }),
  );

  return router;
}
