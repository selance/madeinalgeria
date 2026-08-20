import { env } from "cloudflare:workers";
import type { APIRoute } from "astro";
import type { SitemapEntry } from "@mia/contracts";
import { apiGet } from "../lib/api";
import { renderUrlset, xmlResponse } from "../lib/sitemap";
import { withEdgeCache } from "../lib/edge-cache";

export const prerender = false;

export const GET: APIRoute = async () => {
  const res = await apiGet<SitemapEntry[]>(env, "/v1/projects/sitemap");
  // Without an Arabic blurb, /ar/projects/<slug> renders the English text under
  // Arabic chrome — a duplicate, and a hreflang pair claiming an Arabic
  // alternate that isn't Arabic. Those rows ship English-only until an admin
  // writes descriptionAr, at which point they rejoin the pair automatically.
  const items = (res.data ?? []).map((e) => ({
    path: `/projects/${encodeURIComponent(e.slug)}`,
    lastmod: e.lastmod,
    ...(e.hasAr ? {} : { locales: ["en" as const] }),
  }));
  return withEdgeCache(xmlResponse(renderUrlset(items)), 3600);
};
