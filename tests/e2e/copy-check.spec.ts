import { execFileSync } from "node:child_process";
import { test, expect } from "@playwright/test";
import { copyCheck } from "../../src/lib/copy-check";
import copyRules from "../../src/lib/copy-rules.json";

// The one check of a text against the writing rules (src/lib/copy-check.ts),
// which the lint runs over the site's own strings and Studio over what's typed
// there. Where Studio says it is in studio-config.spec.ts. Run without a
// browser or server.

const problemsIn = copyCheck(copyRules);
const DASH = "This has an em dash. Use a comma, a colon or a full stop.";
const uses = (phrase: string) => `This uses "${phrase}", which the site avoids.`;

const CASES: { name: string; says: Record<string, string[]> }[] = [
  {
    name: "an em dash between words, and not one alone at either end",
    says: {
      "One — two": [DASH],
      "One—two": [DASH],
      "One — two — three": [DASH],
      "—": [],
      " — ": [],
      "— One": [],
      "One —": [],
      "$250–$400": [],
      "": [],
    },
  },
  {
    name: "a banned phrase, by the words that were written",
    says: {
      "I can't wait to meet you.": [uses("can't wait")],
      "I can’t wait to meet you.": [uses("can’t wait")],
      "We're Thrilled.": [uses("Thrilled")],
      "A quiet hour by the river.": [],
    },
  },
  {
    name: "a phrase that only opens an answer, at the start of a line",
    says: {
      "Absolutely. We travel.": [uses("Absolutely.")],
      "Do you travel?\nAbsolutely! Anywhere.": [uses("Absolutely!")],
      "It's absolutely, plainly blue.": [],
      "Yes. Absolutely. We do.": [],
    },
  },
  {
    name: "words, and not the address of a page",
    says: {
      "See https://example.com/curated-weddings for more.": [],
      "It's on [the weddings page](/portfolio/curated).": [],
      "It's on [the curated page](/portfolio/weddings).": [uses("curated")],
      "See https://example.com/weddings — all of it.": [DASH],
    },
  },
  {
    name: "a text on the allowed list for its phrases, and not for a dash",
    says: {
      "White seamless, curated": [],
      "  White seamless, curated": [],
      "White seamless — curated": [DASH],
      "On white seamless, curated": [uses("curated")],
    },
  },
  {
    name: "everything wrong with a text, a sentence for each",
    says: {
      "Thrilled — and honored to be there.": [DASH, uses("Thrilled"), uses("honored to")],
    },
  },
];

for (const { name, says } of CASES) {
  test(`it reads ${name}`, () => {
    for (const [text, problems] of Object.entries(says)) expect(problemsIn(text), JSON.stringify(text)).toEqual(problems);
  });
}

test("the lint reads the site's own strings and Studio's help lines, and finds nothing", () => {
  const said = execFileSync(process.execPath, ["--disable-warning=MODULE_TYPELESS_PACKAGE_JSON", "scripts/check-copy.mjs"], { encoding: "utf8" });
  expect(said.trim()).toBe("Copy check: clean, in src and sanity/schemas.");
});
