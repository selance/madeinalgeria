import { defineMiddleware } from "astro:middleware";
import { withEdgeCache } from "./lib/edge-cache";

/**
 * Shared-cache the on-demand HTML pages at the Cloudflare edge.
 *
 * Every content page is `prerender = false` and re-renders from the API on each
 * request, so a crawler walking ~700 URLs (project, developer, category,
 * language and topic hubs, x2 locales) paid a full SSR + API round trip for
 * every single one. The API responses behind them are already KV-cached, so a
 * short shared TTL with a long stale-while-revalidate keeps pages fresh enough
 * while taking the crawl load off the origin.
 *
 * `s-maxage` only targets shared caches, so browsers still revalidate and a
 * visitor never sees a stale page from their own cache.
 *
 * Note: middleware does NOT run for prerendered pages (about, submit, privacy,
 * terms, 404) — those are served as static assets and already carry the asset
 * layer's own caching.
 */

/** Seconds of shared-cache freshness. Long enough to absorb a crawl burst. */
const HTML_TTL = 300;

/**
 * Paths that must never enter a shared cache. These carry a one-time token in
 * the query string, so an edge-cached response would be keyed by that token and
 * could serve one subscriber's confirmation state to a later request replaying
 * the same URL.
 */
const NEVER_CACHE = ["/newsletter/"];

export const onRequest = defineMiddleware(async (context, next) => {
  const response = await next();

  // Only idempotent reads. A POST response (newsletter confirm/unsubscribe)
  // must never be stored, and non-200s (404 hubs, 502 API failures) must not be
  // cached over a subsequent good response. HEAD is included so its headers
  // mirror GET's — crawlers and uptime checks use it.
  const method = context.request.method;
  if ((method !== "GET" && method !== "HEAD") || response.status !== 200) return response;

  // Routes that set their own policy (sitemaps, RSS, badges via withEdgeCache)
  // have already decided; don't second-guess them.
  if (response.headers.has("Cache-Control")) return response;

  if (!response.headers.get("Content-Type")?.includes("text/html")) return response;

  const path = context.url.pathname;
  if (NEVER_CACHE.some((prefix) => path.startsWith(prefix))) return response;

  try {
    return withEdgeCache(response, HTML_TTL);
  } catch {
    // Some responses (notably anything proxied through from the asset layer)
    // arrive with immutable headers, and `headers.set` throws. Re-wrap the body
    // rather than dropping the page.
    return withEdgeCache(
      new Response(response.body, {
        status: response.status,
        statusText: response.statusText,
        headers: new Headers(response.headers),
      }),
      HTML_TTL,
    );
  }
});
