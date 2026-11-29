// The Blob store the suite runs against. playwright.config.ts gives the app
// BLOB_TOKEN, so the site's own store host is BLOB_STORE_HOST, and the Blob
// API calls go to the stand-in in fake-providers.mjs. Never a real token.

export { getPayloadFromClientToken } from "@vercel/blob/client";

// The store id is the token's fourth "_" part: "store".
export const BLOB_TOKEN = "vercel_blob_rw_store_e2e";
export const BLOB_STORE_HOST = "store.public.blob.vercel-storage.com";

// A file address in the site's store under `prefix` ("portal/",
// "client-plans/"), never used before: project documents are shared across the
// test store, so a fixed address could be listed on another run's project.
export function uniqueFile(prefix: string, name: string): string {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `https://${BLOB_STORE_HOST}/${prefix}${tag}-${name}`;
}
