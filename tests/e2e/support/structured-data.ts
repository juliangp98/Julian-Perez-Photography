// The structured data in a page as it's sent, by type. Each is a plain tag
// (components/JsonLd), so a reader that runs no scripts finds it.
export function structured(html: string): Record<string, Record<string, unknown>[]> {
  const blocks = [...html.matchAll(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/g)].map(
    ([, json]) => JSON.parse(json) as Record<string, unknown>,
  );
  return Object.groupBy(blocks, (b) => String(b["@type"])) as Record<string, Record<string, unknown>[]>;
}
