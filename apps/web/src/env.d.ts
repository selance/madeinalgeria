/// <reference types="astro/client" />

/**
 * The Worker's bindings and vars. Since adapter v13 these are read with
 * `import { env } from "cloudflare:workers"` rather than off
 * `Astro.locals.runtime`, and `cloudflare:workers` types that import as the
 * global `Env`, so this interface is what makes `env.PUBLIC_API_BASE` typecheck.
 */
interface MiaWebEnv {
  ENVIRONMENT: string;
  PUBLIC_API_BASE: string;
  APP_BASE_URL: string;
  SITE_URL: string;
  ASSETS: Fetcher;
}

// `cloudflare:workers` types its `env` export as `Cloudflare.Env`, and the
// adapter's own declarations use the bare global `Env`. Both are declaration
// merge points, so both get the bindings. This is what `wrangler types` writes.
declare namespace Cloudflare {
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merge target
  interface Env extends MiaWebEnv {}
}

// eslint-disable-next-line @typescript-eslint/no-empty-object-type -- declaration merge target
interface Env extends MiaWebEnv {}

type Runtime = import("@astrojs/cloudflare").Runtime;

declare namespace App {
  // `Runtime` is now just `{ cfContext: ExecutionContext }`. The `env`, `cf` and
  // `caches` members moved to `cloudflare:workers`, `Astro.request.cf` and the
  // global `caches`.
  // eslint-disable-next-line @typescript-eslint/no-empty-object-type -- Astro's documented pattern
  interface Locals extends Runtime {}
}

/**
 * Everything here is `PUBLIC_`, so every value is baked into the client bundle
 * and readable by anyone viewing source. Only ever put public identifiers here
 * (analytics measurement IDs, base URLs, PostHog *project* keys). Real secrets
 * go through `wrangler secret put`. This repo is public.
 */
interface ImportMetaEnv {
  /** Build-time bases baked into prerendered pages and islands. */
  readonly PUBLIC_API_BASE_URL: string;
  readonly PUBLIC_APP_BASE_URL: string;
  /** GA4 measurement ID, loaded directly via gtag. No GTM container. */
  readonly PUBLIC_GA4_ID?: string;
  readonly PUBLIC_POSTHOG_KEY?: string;
  readonly PUBLIC_POSTHOG_HOST?: string;
}

interface ImportMeta {
  readonly env: ImportMetaEnv;
}
