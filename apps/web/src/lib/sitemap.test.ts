import { describe, expect, it } from "vitest";
import { renderSitemapIndex, renderUrlset, type SitemapItem } from "./sitemap";

const SITE = "https://www.madeinalgeria.dev";

/** All <loc> values, in document order. */
function locs(xml: string): string[] {
  return [...xml.matchAll(/<loc>([^<]+)<\/loc>/g)].map((m) => m[1]);
}

/** The hreflang alternates attached to the <url> block containing `loc`. */
function alternatesFor(xml: string, loc: string): { hreflang: string; href: string }[] {
  const block = [...xml.matchAll(/<url>.*?<\/url>/g)]
    .map((m) => m[0])
    .find((u) => u.includes(`<loc>${loc}</loc>`));
  if (!block) throw new Error(`no <url> block for ${loc}`);
  return [...block.matchAll(/<xhtml:link rel="alternate" hreflang="([^"]+)" href="([^"]+)"\/>/g)].map(
    (m) => ({ hreflang: m[1], href: m[2] }),
  );
}

describe("renderUrlset", () => {
  it("emits both locales, cross-linked, for a bilingual path", () => {
    const xml = renderUrlset([{ path: "/projects/foo" }]);

    expect(locs(xml)).toEqual([`${SITE}/projects/foo`, `${SITE}/ar/projects/foo`]);

    // Both entries advertise the SAME alternate set, including x-default=en.
    // Google discards a hreflang cluster whose members disagree.
    for (const loc of locs(xml)) {
      expect(alternatesFor(xml, loc)).toEqual([
        { hreflang: "en", href: `${SITE}/projects/foo` },
        { hreflang: "ar", href: `${SITE}/ar/projects/foo` },
        { hreflang: "x-default", href: `${SITE}/projects/foo` },
      ]);
    }
  });

  it("emits a single entry with no alternates for an en-only path", () => {
    // Regression: /terms and /privacy have no /ar route, but were emitted in
    // both locales and cross-linked, so the sitemap advertised a 404 URL.
    const xml = renderUrlset([{ path: "/terms", locales: ["en"] }]);

    expect(locs(xml)).toEqual([`${SITE}/terms`]);
    expect(alternatesFor(xml, `${SITE}/terms`)).toEqual([]);
    expect(xml).not.toContain("/ar/terms");
  });

  it("emits a single entry with no alternates for an ar-only path", () => {
    const xml = renderUrlset([{ path: "/only-ar", locales: ["ar"] }]);

    expect(locs(xml)).toEqual([`${SITE}/ar/only-ar`]);
    expect(alternatesFor(xml, `${SITE}/ar/only-ar`)).toEqual([]);
  });

  it("maps the root path to / and /ar rather than an empty string", () => {
    expect(locs(renderUrlset([{ path: "/" }]))).toEqual([`${SITE}/`, `${SITE}/ar`]);
  });

  it("includes lastmod only when supplied", () => {
    const withMod = renderUrlset([{ path: "/a", lastmod: "2026-07-25T00:00:00.000Z" }]);
    expect(withMod).toContain("<lastmod>2026-07-25T00:00:00.000Z</lastmod>");
    expect(renderUrlset([{ path: "/a" }])).not.toContain("<lastmod>");
  });

  it("escapes XML metacharacters in paths", () => {
    const xml = renderUrlset([{ path: "/projects/topic/a&b" }]);
    expect(xml).toContain("a&amp;b");
    expect(xml).not.toMatch(/a&b/);
  });

  it("handles a mixed batch without leaking locales between items", () => {
    const items: SitemapItem[] = [{ path: "/projects" }, { path: "/privacy", locales: ["en"] }];
    expect(locs(renderUrlset(items))).toEqual([
      `${SITE}/projects`,
      `${SITE}/ar/projects`,
      `${SITE}/privacy`,
    ]);
  });
});

describe("renderSitemapIndex", () => {
  it("absolutizes every child sitemap path", () => {
    const xml = renderSitemapIndex(["/sitemap-static.xml", "/sitemap-projects.xml"]);
    expect(locs(xml)).toEqual([`${SITE}/sitemap-static.xml`, `${SITE}/sitemap-projects.xml`]);
    expect(xml).toContain("<sitemapindex");
  });
});
