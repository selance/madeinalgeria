import type { APIRoute } from "astro";
import { renderUrlset, xmlResponse, type SitemapItem } from "../lib/sitemap";
import { withEdgeCache } from "../lib/edge-cache";

export const prerender = false;

// The fixed pages + hub landing pages (both locales are emitted per path).
const STATIC_PATHS = [
  "/",
  "/projects",
  "/projects/top",
  "/projects/new",
  "/developers",
  "/about",
  "/submit",
  "/hire",
  "/sitemap",
  "/lists",
];

// The legal pages are served at the root path only — there is no /ar/terms or
// /ar/privacy route, so they must not be emitted or cross-linked as one.
const EN_ONLY_PATHS = ["/terms", "/privacy"];

const ITEMS: SitemapItem[] = [
  ...STATIC_PATHS.map((path) => ({ path })),
  ...EN_ONLY_PATHS.map((path) => ({ path, locales: ["en" as const] })),
];

export const GET: APIRoute = () => withEdgeCache(xmlResponse(renderUrlset(ITEMS)), 3600);
