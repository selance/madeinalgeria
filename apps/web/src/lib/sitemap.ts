import { SITE } from "./site";
import { localizePath, type Locale } from "./i18n";
import { escapeXml } from "./edge-cache";

/**
 * XML sitemap builders. Most content paths exist in both locales, so each base
 * path emits two <url> entries (en + ar), and each carries xhtml:link alternates
 * (en / ar / x-default=en) so Google pairs the localized versions correctly.
 *
 * Items that exist in only one locale (the legal pages live at the root path
 * only) set `locales` and get neither the extra <url> nor an alternate pointing
 * at a URL that would 404.
 */

const BOTH_LOCALES: Locale[] = ["en", "ar"];

export interface SitemapItem {
  /** Locale-agnostic, already-encoded site-relative path, e.g. "/projects/foo". */
  path: string;
  /** ISO 8601 lastmod, optional. */
  lastmod?: string;
  /** Locales this path is actually served in. Defaults to both. */
  locales?: Locale[];
}

function absolute(path: string): string {
  return new URL(path, SITE).toString();
}

function urlEntry(path: string, item: SitemapItem, locales: Locale[]): string {
  const loc = absolute(path);
  // A lone-locale page gets no hreflang set at all: a one-entry set is
  // meaningless to Google and a two-entry set would advertise a 404.
  const alternates =
    locales.length > 1
      ? locales
          .map(
            (l) =>
              `<xhtml:link rel="alternate" hreflang="${l}" href="${escapeXml(absolute(localizePath(item.path, l)))}"/>`,
          )
          .concat(
            `<xhtml:link rel="alternate" hreflang="x-default" href="${escapeXml(absolute(localizePath(item.path, "en")))}"/>`,
          )
          .join("")
      : "";
  const lastmod = item.lastmod ? `<lastmod>${escapeXml(item.lastmod)}</lastmod>` : "";
  return `<url><loc>${escapeXml(loc)}</loc>${alternates}${lastmod}</url>`;
}

/** A <urlset> emitting each item in every locale it is served in. */
export function renderUrlset(items: SitemapItem[]): string {
  const urls = items
    .flatMap((item) => {
      const locales = item.locales ?? BOTH_LOCALES;
      return locales.map((l) => urlEntry(localizePath(item.path, l), item, locales));
    })
    .join("");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9" ` +
    `xmlns:xhtml="http://www.w3.org/1999/xhtml">${urls}</urlset>`
  );
}

/** The sitemap index, pointing at absolute child-sitemap URLs. */
export function renderSitemapIndex(childPaths: string[]): string {
  const entries = childPaths
    .map((p) => `<sitemap><loc>${escapeXml(absolute(p))}</loc></sitemap>`)
    .join("");
  return (
    `<?xml version="1.0" encoding="UTF-8"?>` +
    `<sitemapindex xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">${entries}</sitemapindex>`
  );
}

/** Standard XML response with the shared edge cache. */
export function xmlResponse(body: string): Response {
  return new Response(body, { headers: { "Content-Type": "application/xml; charset=utf-8" } });
}
