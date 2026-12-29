import type { Page } from "@playwright/test";

// What the page has given Sentry from here on. Sentry is off in a run, so its
// client is there and sends nothing.
export async function reportsOf(page: Page): Promise<() => Promise<unknown[]>> {
  type Client = { captureException: (err: unknown, hint: { captureContext?: unknown }) => string };
  type Sentry = Record<string, { defaultCurrentScope: { getClient(): Client } }> & { version: string };
  await page.evaluate(() => {
    const seen: unknown[] = [];
    const { __SENTRY__: sentry } = window as unknown as { __SENTRY__: Sentry };
    sentry[sentry.version].defaultCurrentScope.getClient().captureException = (_err, { captureContext }) => {
      seen.push(captureContext);
      return "";
    };
    Object.assign(window, { seen });
  });
  return () => page.evaluate(() => (window as unknown as { seen: unknown[] }).seen);
}
