/// <reference types="astro/client" />

interface MiaWebEnv {
  ENVIRONMENT: string;
  PUBLIC_API_BASE: string;
  APP_BASE_URL: string;
  SITE_URL: string;
  ASSETS: Fetcher;
}

type Runtime = import("@astrojs/cloudflare").Runtime<MiaWebEnv>;

declare namespace App {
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
