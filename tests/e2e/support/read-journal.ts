// Reads the journal through the site's own queries (src/sanity/queries.ts),
// with each query evaluated over the posts given as JSON rather than sent to
// Sanity, which the suite has none of. An answer is kept and given again, as
// Next keeps one, so what a page reads two hours later is what was kept.
// Prints what each read found, by slug, how long each read of a post's address
// and of the journal's list may be kept, and the pages the sitemap gives a date. Run with node --import
// tsx.

async function main() {
  // Before the client is imported, so the queries take the site as configured.
  process.env.NEXT_PUBLIC_SANITY_PROJECT_ID = "placeholder";
  process.env.NEXT_PUBLIC_SANITY_DATASET = "production";
  const { runQuery } = await import("./studio-query.mjs");
  const { sanityClient } = await import("../../../src/sanity/client");
  const queries = await import("../../../src/sanity/queries");
  const { default: sitemap } = await import("../../../src/app/sitemap");

  const dataset: unknown[] = JSON.parse(process.argv[2]);
  const answers = new Map<string, unknown>();
  let lives: (number | undefined)[] = [];
  sanityClient.fetch = (async (
    query: string,
    params: Record<string, unknown> = {},
    options: { next?: { revalidate?: number } } = {},
  ) => {
    lives.push(options.next?.revalidate);
    const key = JSON.stringify([query, params]);
    if (!answers.has(key)) {
      answers.set(key, await runQuery(dataset, query, params));
    }
    return answers.get(key);
  }) as typeof sanityClient.fetch;

  const slugs = [...new Set(dataset.map((d) => (d as { slug: { current: string } }).slug.current))];
  const open = async () => {
    const found: Record<string, string | null> = {};
    const kept: Record<string, (number | undefined)[]> = {};
    for (const slug of slugs) {
      lives = [];
      found[slug] = (await queries.getPostBySlug(slug))?._id ?? null;
      kept[slug] = [...lives];
    }
    return { found, kept };
  };
  const list = async () => {
    lives = [];
    const slugs = (await queries.getAllPosts()).map((p) => p.slug);
    return { slugs, lives: [...lives] };
  };
  const now = await open();
  const journal = [await list()];
  const lists = {
    addresses: (await queries.getPostSlugs()).map((p) => [p.slug, p.publishedAt]),
    featured: (await queries.getFeaturedPostFromSanity())?.slug ?? null,
    related: (await queries.getRelatedPosts("another")).map((p) => p.slug),
    dated: (await sitemap()).filter((page) => page.lastModified),
  };
  const clock = Date.now;
  Date.now = () => clock() + 2 * 3_600_000;
  const later = await open();
  journal.push(await list());
  process.stdout.write(JSON.stringify({ now, later, journal, ...lists }));
}

void main();
