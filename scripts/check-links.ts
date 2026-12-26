// Follows a site's own links and says which of its links, pictures and page
// anchors don't work. It only reads, and asks nothing of any other site: links
// that leave are listed, to look at by hand, and pictures kept elsewhere, as
// Studio's photos are, are only counted. The menus are left out, since they
// aren't in a page until it's opened (tests/e2e/public/links.spec.ts opens
// them).
//
//   npm run check:links -- https://julianperezphotography.com

import { crawl } from "../tests/e2e/support/links";

async function main() {
  const site = process.argv[2];
  if (!site || !URL.canParse(site)) {
    console.error("Usage: npm run check:links -- <address of the site>");
    process.exit(2);
  }
  const { asked, broken, outside, picturesElsewhere } = await crawl(site);
  console.log(`${outside.length} links leave the site (not checked):`);
  for (const line of outside) console.log(`  ${line}`);
  console.log(`${picturesElsewhere} pictures and films are kept on another site (not checked).`);
  console.log(`\n${asked} addresses checked, ${broken.length} not working${broken.length ? ":" : "."}`);
  for (const line of broken) console.log(`  ${line}`);
  process.exit(broken.length ? 1 : 0);
}

main().catch((err) => {
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});
