// The one check of a text against the writing rules (copy-rules.json): no em
// dash and no banned phrase. The lint runs it over the site's own strings
// (scripts/check-copy.mjs), Studio over what's typed there
// (sanity/schemas/wording.ts), and the suite over the email templates. It
// imports nothing, so plain Node loads it: the rules are handed in.

export type CopyRules = { banned: { phrase: string; pattern?: string }[]; allow: string[] };

const escape = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// What's wrong with a text by these rules, a sentence for each, and none when
// it's fine. An address in it isn't words, so it's set aside first. A dash
// alone at either end stands for something left out, and doesn't count.
export function copyCheck({ banned, allow }: CopyRules): (text: string) => string[] {
  const phrases = banned.map((b) => new RegExp(b.pattern ?? escape(b.phrase), "im"));
  return (text) => {
    const words = text
      .replace(/https?:\/\/\S+/gi, "link")
      .replace(/\]\([^)\s]*\)/g, "](link)")
      .trim();
    const dash = words.replace(/^—|—$/g, "").includes("—") ? ["This has an em dash. Use a comma, a colon or a full stop."] : [];
    if (allow.some((start) => words.startsWith(start))) return dash;
    const said = phrases.flatMap((rx) => rx.exec(words)?.[0] ?? []);
    return [...dash, ...said.map((phrase) => `This uses "${phrase}", which the site avoids.`)];
  };
}
