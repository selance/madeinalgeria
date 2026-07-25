import type { APIRoute } from "astro";
import { renderUrlset, xmlResponse } from "../lib/sitemap";
import { withEdgeCache } from "../lib/edge-cache";
import { CURATED_LISTS } from "../lib/lists";

export const prerender = false;

// Curated lists are the only hand-written pages on the site, so they get their
// own child sitemap rather than being buried in the static one.
export const GET: APIRoute = () =>
  withEdgeCache(
    xmlResponse(renderUrlset(CURATED_LISTS.map((l) => ({ path: `/lists/${l.slug}` })))),
    3600,
  );
