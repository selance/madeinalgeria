/**
 * Product events.
 *
 * GA4 gives pageviews, which cannot answer the questions that actually matter
 * here: does anyone copy the badge, do submissions complete or get abandoned,
 * does the studio link on a curated list ever get clicked. Those are the ones
 * worth instrumenting.
 *
 * Safe to call from anywhere: when PostHog has no key configured (every
 * environment except production today) `window.posthog` is undefined and this
 * is a no-op rather than a crash.
 */

type PostHogLike = { capture: (event: string, props?: Record<string, unknown>) => void };

export type AnalyticsEvent =
  | "badge_copied"
  | "submit_started"
  | "submit_completed"
  | "submit_failed"
  | "newsletter_subscribed"
  | "studio_clicked";

export function track(event: AnalyticsEvent, props?: Record<string, unknown>): void {
  if (typeof window === "undefined") return;
  const ph = (window as unknown as { posthog?: PostHogLike }).posthog;
  try {
    ph?.capture(event, props);
  } catch {
    // Analytics must never break a form submission.
  }
}
