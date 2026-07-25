import { env } from "cloudflare:test";
import { describe, expect, it } from "vitest";
import { createApp } from "../src/app";
import { getAuth } from "../src/container";
import { BULK_REVIEW_MAX_IDS } from "@mia/contracts";

/**
 * Bulk review exists because discovery lands thousands of rows as `pending` and
 * the per-project endpoint cannot clear that backlog.
 *
 * The case that matters here is the D1 statement limit: the repo chunks ids at
 * 80 per UPDATE because the SET clause spends bound params too, so a batch that
 * crosses the boundary is the one that would break in production and nowhere
 * else. Everything else (approvedAt stamping, single cache bump, partial
 * matches) is unit-tested in @mia/module-projects against a stubbed repo.
 */

const app = createApp();
const ROUTE = "/v1/projects/bulk-review";
const PASSWORD = "Str0ngPassw0rd!";
const ADMIN = "gate@example.com";

let ipSeq = 200;
const signInInit = (email: string): RequestInit => {
  const ip = `10.0.1.${++ipSeq}`;
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", "CF-Connecting-IP": ip, "X-Forwarded-For": ip },
    body: JSON.stringify({ email, password: PASSWORD }),
  };
};

async function adminToken(): Promise<string> {
  try {
    await getAuth(env).api.signUpEmail({
      body: { email: ADMIN, password: PASSWORD, name: "Gate" },
    });
  } catch (error) {
    if (!String((error as Error).message).includes("already exists")) throw error;
  }
  await env.DB_CORE.prepare("UPDATE user SET role = 'admin', email_verified = 1 WHERE email = ?")
    .bind(ADMIN)
    .run();
  const res = await app.request("/v1/auth/sign-in/email", signInInit(ADMIN), env);
  expect(res.status).toBe(200);
  return ((await res.json()) as { token: string }).token;
}

function postAs(token: string, body: unknown): RequestInit {
  return {
    method: "POST",
    headers: { "Content-Type": "application/json", Authorization: `Bearer ${token}` },
    body: JSON.stringify(body),
  };
}

/** Insert `n` rows, returning their ids. */
async function seedPending(
  n: number,
  prefix: string,
  opts: { stars?: number; status?: string } = {},
): Promise<number[]> {
  const now = Math.floor(Date.now() / 1000);
  const ids: number[] = [];
  for (let i = 0; i < n; i++) {
    const slug = `${prefix}-${i}`;
    const { results } = await env.DB_CORE.prepare(
      `INSERT INTO projects
         (slug, repo_full_name, name, html_url, stars, owner_login, status, source,
          is_featured, created_at, updated_at)
       VALUES (?, ?, ?, ?, ?, ?, ?, 'seed', 0, ?, ?) RETURNING id`,
    )
      .bind(
        slug,
        `${prefix}/${slug}`,
        slug,
        `https://github.com/${prefix}/${slug}`,
        opts.stars ?? 10,
        prefix,
        opts.status ?? "pending",
        now,
        now,
      )
      .run<{ id: number }>();
    ids.push(results[0]!.id);
  }
  return ids;
}

async function statusOf(id: number): Promise<string> {
  const row = await env.DB_CORE.prepare("SELECT status FROM projects WHERE id = ?")
    .bind(id)
    .first<{ status: string }>();
  return row!.status;
}

async function statusesOf(ids: number[]): Promise<string[]> {
  const { results } = await env.DB_CORE.prepare(
    `SELECT status FROM projects WHERE id IN (${ids.map(() => "?").join(",")})`,
  )
    .bind(...ids)
    .run<{ status: string }>();
  return results.map((r) => r.status);
}

describe("POST /v1/projects/bulk-review", () => {
  it("401s an anonymous caller", async () => {
    const res = await app.request(ROUTE, postAs("", { ids: [1], status: "approved" }), env);
    expect(res.status).toBe(401);
  });

  it("approves a batch that spans more than one 80-id D1 chunk", async () => {
    const token = await adminToken();
    // 85 > the 80-id chunk size, so this needs two UPDATE statements to succeed.
    const ids = await seedPending(85, "chunkspan");

    const res = await app.request(ROUTE, postAs(token, { ids, status: "approved" }), env);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { updated: number } }).data.updated).toBe(85);

    const statuses = await statusesOf(ids);
    expect(statuses).toHaveLength(85);
    expect(statuses.every((s) => s === "approved")).toBe(true);
  });

  it("counts only rows that existed, ignoring unknown ids", async () => {
    const token = await adminToken();
    const ids = await seedPending(2, "partial");

    const res = await app.request(
      ROUTE,
      postAs(token, { ids: [...ids, 999_999], status: "approved" }),
      env,
    );
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { updated: number } }).data.updated).toBe(2);
  });

  it("rejects an empty id list", async () => {
    const token = await adminToken();
    const res = await app.request(ROUTE, postAs(token, { ids: [], status: "approved" }), env);
    expect(res.status).toBe(400);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("bad_request");
  });

  it("rejects a batch over the cap", async () => {
    const token = await adminToken();
    const ids = Array.from({ length: BULK_REVIEW_MAX_IDS + 1 }, (_, i) => i + 1);
    const res = await app.request(ROUTE, postAs(token, { ids, status: "approved" }), env);
    expect(res.status).toBe(400);
  });

  it("rejects a status outside approved/rejected", async () => {
    const token = await adminToken();
    const res = await app.request(ROUTE, postAs(token, { ids: [1], status: "pending" }), env);
    expect(res.status).toBe(400);
  });

  it("threshold sweep approves only pending rows at or above the bar", async () => {
    const token = await adminToken();
    const above = await seedPending(3, "thr-above", { stars: 40 });
    const below = await seedPending(2, "thr-below", { stars: 4 });
    // Already-rejected AND above the bar: a sweep must not resurrect it.
    const [rejected] = await seedPending(1, "thr-rejected", { stars: 90, status: "rejected" });

    const res = await app.request(
      "/v1/projects/bulk-review-by-stars",
      postAs(token, { minStars: 10, status: "approved" }),
      env,
    );
    expect(res.status).toBe(200);
    const { updated } = ((await res.json()) as { data: { updated: number } }).data;
    expect(updated).toBeGreaterThanOrEqual(3);

    for (const id of above) expect(await statusOf(id)).toBe("approved");
    for (const id of below) expect(await statusOf(id)).toBe("pending");
    expect(await statusOf(rejected!)).toBe("rejected");
  });

  it("review-preview counts without writing", async () => {
    const token = await adminToken();
    const ids = await seedPending(4, "preview", { stars: 500 });

    const res = await app.request(
      "/v1/projects/review-preview?minStars=500",
      { headers: { Authorization: `Bearer ${token}` } },
      env,
    );
    expect(res.status).toBe(200);
    const { count } = ((await res.json()) as { data: { count: number } }).data;
    expect(count).toBeGreaterThanOrEqual(4);

    for (const id of ids) expect(await statusOf(id)).toBe("pending");
  });

  it("rejects a negative threshold", async () => {
    const token = await adminToken();
    const res = await app.request(
      "/v1/projects/bulk-review-by-stars",
      postAs(token, { minStars: -1, status: "approved" }),
      env,
    );
    expect(res.status).toBe(400);
  });

  it("exposes cache invalidation for out-of-band SQL seeds", async () => {
    // The discovery seed writes straight to D1 and cannot bump the cache
    // version, which is how freshly seeded columns stayed invisible in prod.
    const token = await adminToken();
    const res = await app.request("/v1/projects/cache/invalidate", postAs(token, {}), env);
    expect(res.status).toBe(200);
    expect(((await res.json()) as { data: { invalidated: boolean } }).data.invalidated).toBe(true);
  });

  it("401s cache invalidation for an anonymous caller", async () => {
    const res = await app.request("/v1/projects/cache/invalidate", postAs("", {}), env);
    expect(res.status).toBe(401);
  });

  it("is not shadowed by the /:id param route", async () => {
    // `bulk-review` must resolve as a literal path, not as id="bulk-review".
    const token = await adminToken();
    const res = await app.request(ROUTE, postAs(token, { ids: [], status: "approved" }), env);
    // A 400 from the body schema proves we reached THIS handler; the /:id
    // family would have failed on the id parse instead.
    const body = (await res.json()) as { error: { message: string } };
    expect(body.error.message).toBe("Validation failed");
  });
});
