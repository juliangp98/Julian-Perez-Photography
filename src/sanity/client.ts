// Shared Sanity read client. Every server-side fetch goes through this so
// caching and API version stay uniform across the site.
//
// `useCdn: false`: every read is of Studio itself, never of its CDN's copy.
// Next keeps each answer for up to an hour, so there are few reads, and one
// made right after a publish has to see what was published: the webhook can
// arrive before the CDN's copy has caught up, and the old words would then be
// kept for that hour.
//
// Why the placeholder projectId: `createClient({ projectId: "" })` throws
// synchronously ("Configuration must contain `projectId`"), which breaks
// the production build on fresh clones where env isn't set yet. Passing a
// sentinel string keeps the client constructible, and every fetch path
// gates on `isSanityConfigured()` before doing anything network-bound — so
// the placeholder never leaks into an actual request. (An earlier version
// used a lazy Proxy; @sanity/image-url reads projectId/dataset in a way
// that didn't go through the Proxy, producing
// `cdn.sanity.io/images/undefined/undefined/...` URLs. Eager construction
// with a placeholder sidesteps that entirely.)
//
// Draft-mode / preview token is intentionally NOT wired here. Adding it
// means a second `createClient()` that takes `perspective: 'previewDrafts'`
// plus a read token read from `SANITY_API_READ_TOKEN`, and a small draft-
// mode route pair (`/api/preview/enable` + `/api/preview/disable`) that
// `cookies().set()` the draft-mode cookie. The Studio Presentation tool
// would then point at those routes. Deferred until there's an editor
// workflow that needs it.

import { createClient } from "next-sanity";

// apiVersion pinned to a specific date so responses stay stable even if
// Sanity evolves defaults later. Bump intentionally, not on autopilot.
const API_VERSION = "2024-05-01";

// Valid-shaped but obviously-not-real values used only when env is unset
// OR the provided env value fails Sanity's own construction-time validation.
// Never reach the wire because of the `isSanityConfigured()` gates.
const PLACEHOLDER_PROJECT_ID = "placeholder";
const PLACEHOLDER_DATASET = "production";

// Sanity validates projectId + dataset strings on `createClient()`
// construction — if either fails, it throws synchronously and the Next
// build crashes at module evaluation (every page that pulls in
// src/lib/content.ts cascades here). The sanitize + validate pass
// below runs first so a misconfigured deploy env can't take the build
// down. Symptoms seen in the wild:
//   - trailing whitespace from copy/paste
//   - wrapping quotes (`"production"`) kept from a .env file when pasted
//     into a deploy UI that treats them as literal
//   - uppercase letters (`Production` instead of `production`)
//
// Regex mirrors Sanity's own: lowercase letters + digits + underscores
// + dashes, optional leading tilde for dataset aliases, max 64 chars.
// Project IDs don't support the tilde but otherwise share the rule set.
const DATASET_PATTERN = /^~?[a-z0-9][a-z0-9_-]{0,63}$/;
const PROJECT_ID_PATTERN = /^[a-z0-9][a-z0-9-]{0,63}$/;

function sanitize(value: string | undefined): string | undefined {
  if (typeof value !== "string") return undefined;
  const trimmed = value.trim().replace(/^["']|["']$/g, "");
  return trimmed.length > 0 ? trimmed : undefined;
}

function validate(
  value: string | undefined,
  pattern: RegExp,
  label: string,
  fallback: string,
): { value: string; ok: boolean } {
  if (value === undefined) return { value: fallback, ok: false };
  if (pattern.test(value)) return { value, ok: true };
  console.warn(
    `[sanity/client] NEXT_PUBLIC_SANITY_${label}=${JSON.stringify(value)} is not a valid Sanity ${label.toLowerCase()} (expected ${pattern.source}). Falling back to ${JSON.stringify(fallback)}; fix the env var in your deploy settings to restore Sanity-backed content.`,
  );
  return { value: fallback, ok: false };
}

const rawProjectId = sanitize(process.env.NEXT_PUBLIC_SANITY_PROJECT_ID);
const rawDataset = sanitize(process.env.NEXT_PUBLIC_SANITY_DATASET);

const projectId = validate(
  rawProjectId,
  PROJECT_ID_PATTERN,
  "PROJECT_ID",
  PLACEHOLDER_PROJECT_ID,
);
const dataset = validate(
  rawDataset,
  DATASET_PATTERN,
  "DATASET",
  PLACEHOLDER_DATASET,
);

// Where reads go when the tests' stand-in for Studio answers them
// (tests/e2e/support/fake-providers.mjs). It has to be on this computer, and
// the live site takes none: visitors would be shown made-up content.
const STAND_IN_PATTERN = /^http:\/\/(localhost|127\.0\.0\.1)(:\d+)?$/;

function standInHost(): string | undefined {
  const host = sanitize(process.env.SANITY_API_HOST);
  if (!host) return undefined;
  if (process.env.VERCEL_ENV !== "production" && STAND_IN_PATTERN.test(host)) return host;
  console.warn("[sanity/client] SANITY_API_HOST is only for the tests' stand-in on this computer, so it's ignored and Studio is read as usual.");
  return undefined;
}

const standIn = standInHost();

// How long a read may take, its two more tries included, before it counts as
// failed (src/lib/studio-read.ts). Well inside Sanity's own wait for the
// webhook, and what any function may run.
export const ANSWER_WITHIN_MS = 10_000;

export const sanityClient = createClient({
  projectId: projectId.value,
  dataset: dataset.value,
  apiVersion: API_VERSION,
  useCdn: false,
  timeout: ANSWER_WITHIN_MS,
  maxRetries: 2,
  // The stand-in has one address for every project, so the project's id isn't
  // put in front of it.
  ...(standIn && { apiHost: standIn, useProjectHostname: false }),
});

// Single truth for "is there enough env to actually call Sanity?". The
// journal pages consult this before fetching so a fresh clone without
// env — or a deploy with a malformed env value — still builds and
// renders a graceful placeholder instead of throwing. Same pattern used
// for Resend/Twilio in src/lib/email/notify.ts + src/lib/sms.ts.
//
// The `ok` flags come from the validator above: a projectId of
// `PLACEHOLDER_PROJECT_ID` means either "unset" or "set-but-invalid" —
// either way the client shouldn't hit the network. Dataset validity matters
// because the image URL builder reads it directly and a bad value
// produces `cdn.sanity.io/images/.../undefined/...` URLs downstream.
export function isSanityConfigured(): boolean {
  return projectId.ok && dataset.ok;
}
