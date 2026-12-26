// How the stand-ins for Studio answer a read: the query the site sent, run over
// documents held on this computer. studio-stand-in.ts answers with it in a
// script's own process, and fake-providers.mjs over HTTP for a whole site.

// The path Sanity's client reads at: /v<date>/data/query/<dataset>.
export const STUDIO_READ = /^\/v[\d-]+\/data\/query\/[^/]+$/;

/**
 * A read's query and its parameters, as the client puts them in an address:
 * each parameter under its name with a $ in front, its value as JSON.
 * @param {URLSearchParams} search
 * @returns {{ query: string, params: Record<string, unknown> }}
 */
export function askedOf(search) {
  const params = [...search].filter(([name]) => name.startsWith("$"));
  return {
    query: search.get("query") ?? "",
    params: Object.fromEntries(params.map(([name, value]) => [name.slice(1), JSON.parse(value)])),
  };
}

/**
 * What Studio would answer, null when the query finds nothing. Throws on a
 * query it can't run. groq-js is loaded here, so a run of the fake providers
 * that is never asked about Studio doesn't load it.
 * @param {unknown[]} dataset
 * @param {string} query
 * @param {Record<string, unknown>} [params]
 * @returns {Promise<unknown>}
 */
export async function runQuery(dataset, query, params = {}) {
  const { evaluate, parse } = await import("groq-js");
  return (await (await evaluate(parse(query, { params }), { dataset, params })).get()) ?? null;
}
