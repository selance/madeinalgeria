// @ts-check
import { defineConfig } from "astro/config";
import cloudflare from "@astrojs/cloudflare";
import react from "@astrojs/react";
import tailwindcss from "@tailwindcss/vite";

// Static-first marketing site: pages prerender to assets at build; a few
// interactive pages (newsletter confirm/unsubscribe) opt OUT with
// `export const prerender = false` and render on demand in the Worker.
export default defineConfig({
  output: "static",
  // English default at the root, Arabic under /ar. Pages pass the locale
  // explicitly (thin /ar wrappers around shared page components) — no
  // fallback-rewrite magic, so static and on-demand routes behave identically.
  i18n: {
    defaultLocale: "en",
    locales: ["en", "ar"],
    routing: { prefixDefaultLocale: false },
  },
  // One canonical URL form (no trailing slash). `format: "file"` emits `/x.html`
  // (served at `/x`) so static pages aren't 307'd to `/x/` by the CF asset layer.
  trailingSlash: "never",
  build: { format: "file" },
  // This site stores no session state, so keep the adapter from auto-wiring the
  // Cloudflare KV session driver. Without this the deploy provisions a SESSION
  // KV namespace nothing reads, and the session runtime stays in the bundle.
  session: false,
  // No `platformProxy` option since adapter v13: `astro dev`, `astro preview`
  // and build-time prerendering all run inside workerd, so bindings and vars
  // come from the wrangler config directly.
  //
  // `imageService: "passthrough"` keeps the pre-v13 behaviour for a site that
  // uses no `astro:assets` images. The adapter now defaults to
  // "cloudflare-binding", which would attach an IMAGES binding nothing uses.
  adapter: cloudflare({ imageService: "passthrough" }),
  integrations: [react()],
  vite: {
    plugins: [tailwindcss()],
  },
});
