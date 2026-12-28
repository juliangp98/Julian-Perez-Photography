// The Blob store the suite runs against. playwright.config.ts gives the app
// BLOB_TOKEN, so the site's own store host is BLOB_STORE_HOST, a private
// store's, as production's is. The Blob API calls and file reads go to the
// stand-in in fake-providers.mjs, which answers a read only with this token.
// Never a real token.

export { getPayloadFromClientToken } from "@vercel/blob/client";

// The store id is the token's fourth "_" part: "store".
export const BLOB_TOKEN = "vercel_blob_rw_store_e2e";
export const BLOB_STORE_HOST = "store.private.blob.vercel-storage.com";

// A file address in the site's store under `prefix` ("portal/",
// "client-plans/", "questionnaires/<slug>/"), never used before: project
// documents are found across the whole store, so a fixed address could be
// listed on another test's project.
export function uniqueFile(prefix: string, name: string): string {
  const tag = `${Date.now().toString(36)}${Math.random().toString(36).slice(2, 8)}`;
  return `https://${BLOB_STORE_HOST}/${prefix}${tag}-${name}`;
}

const SUFFIX_CHARS = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789";

// A random part as Blob adds to a stored file's name: 30 letters and digits.
export const blobSuffix = () =>
  Array.from({ length: 30 }, () => SUFFIX_CHARS[Math.floor(Math.random() * SUFFIX_CHARS.length)]).join("");

// A file address under `prefix` as Blob makes one, its random part before the
// extension, which the file cleanup tells a file by. `name` has an extension.
export function suffixedFile(prefix: string, name: string): string {
  return `https://${BLOB_STORE_HOST}/${prefix}${name.replace(/\.[^.]*$/, (ext) => `-${blobSuffix()}${ext}`)}`;
}
