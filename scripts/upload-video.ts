/**
 * Upload a local video file to Vercel Blob and print the public URL.
 *
 * Use case: wedding films whose music tracks get blocked on YouTube need
 * to be self-hosted. This script handles the upload step so the URL can
 * be pasted into the matching `videoEntry`'s "Blob URL" field in Sanity
 * Studio.
 *
 * Prereqs:
 *   - A public Vercel Blob store's read-write token, as
 *     `BLOB_READ_WRITE_TOKEN`. A film is public, so it needs a public store
 *     of its own: the site's store (the `BLOB_READ_WRITE_TOKEN` in
 *     `.env.local`, used for questionnaire uploads, portal files and plan
 *     PDFs) is private, and refuses a public upload. Create one at
 *     https://vercel.com/<account>/<project>/stores → a new Blob store with
 *     public access → "Connect" → copy the read-write token, and give it on
 *     the command line, where it wins over `.env.local`. Without a public
 *     store, films stay on YouTube.
 *
 * Usage:
 *   BLOB_READ_WRITE_TOKEN=<public store token> npm run upload-video -- ./path/to/wedding-film.mp4
 *
 * What it does:
 *   - Reads the file from disk.
 *   - Uploads to Vercel Blob under the key
 *     `wedding-films/<basename>` with a randomized suffix (Vercel's
 *     `addRandomSuffix` default) so re-uploads don't collide.
 *   - Prints the public URL.
 *
 * Notes:
 *   - Files larger than ~4.5 MB stream in chunks automatically (the
 *     `@vercel/blob` `put` helper handles multipart for large
 *     payloads). Wedding films at 500 MB-1 GB upload fine.
 *   - The blob is set to public access, so there's no auth gate on
 *     playback. Don't upload anything you wouldn't want shared.
 *   - Thumbnail still needs to be exported manually from the editor
 *     and dropped at `/public/portfolio/wedding-films/thumbnails/...`.
 */
import { put } from "@vercel/blob";
import { readFile } from "node:fs/promises";
import { basename } from "node:path";

const filePath = process.argv[2];
if (!filePath) {
  console.error("✖ Missing file path.");
  console.error("  Usage: BLOB_READ_WRITE_TOKEN=<public store token> npm run upload-video -- ./path/to/video.mp4");
  process.exit(1);
}

const token = process.env.BLOB_READ_WRITE_TOKEN;
if (!token) {
  console.error("✖ BLOB_READ_WRITE_TOKEN is not set.");
  console.error(
    "  Give a public Blob store's read-write token on the command line. The site's own store (the token in .env.local) is private and refuses a public upload.",
  );
  process.exit(1);
}

async function upload() {
  const data = await readFile(filePath);
  const sizeMB = (data.byteLength / (1024 * 1024)).toFixed(1);
  const key = `wedding-films/${basename(filePath)}`;
  console.log(`→ Uploading ${basename(filePath)} (${sizeMB} MB) to ${key}…`);
  const result = await put(key, data, {
    access: "public",
    token,
    contentType: "video/mp4",
  });
  console.log("");
  console.log(`✔ Uploaded.`);
  console.log(`  URL: ${result.url}`);
  console.log("");
  console.log("  Next steps:");
  console.log(
    "    1. In Sanity Studio → Portfolios → Wedding Films → add a Video Entry.",
  );
  console.log(
    "       Set Source Kind to 'Self-hosted (Vercel Blob)' and paste the URL",
  );
  console.log("       above into the Blob URL field.");
  console.log(
    "    2. Drop a thumbnail at /public/portfolio/wedding-films/thumbnails/<slug>.jpg",
  );
  console.log(
    "       (blob entries have no auto-thumbnail fallback — required).",
  );
  console.log("");
  console.log(
    "  Optional: also backfill the entry into wedding-films.videos[] in",
  );
  console.log(
    "  src/lib/portfolios-data.ts so the film keeps rendering if Sanity is",
  );
  console.log(
    "  ever unreachable. Studio is the source of truth for ongoing edits;",
  );
  console.log(
    "  the data file is a fallback safety net.",
  );
}

upload().catch((err) => {
  console.error("✖ Upload failed:", err);
  if (String(err).toLowerCase().includes("private")) {
    console.error(
      "  This token is for a private store. Give a public store's token on the command line; see the header of scripts/upload-video.ts.",
    );
  }
  process.exit(1);
});
