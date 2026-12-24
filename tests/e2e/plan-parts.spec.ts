import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { test, expect } from "@playwright/test";

// What the two planning PDFs share (src/lib/pdf/parts.tsx): how a couple is
// named, how a time reads, a section and its lines, and the foot of a page.
// Each plan is drawn as a PDF in a process of its own, without a browser or
// server. That one is made, emailed and downloaded is in plan-pdf.spec.ts.

type Plan = "weddings" | "wedding-films";

async function drawn(plan: Plan, answers: Record<string, string | string[]>): Promise<string[][]> {
  const { stdout } = await promisify(execFile)(
    process.execPath,
    ["--import", "tsx", "tests/e2e/support/render-plan.tsx", plan, JSON.stringify(answers)],
    { timeout: 60_000, maxBuffer: 4 * 1024 * 1024 },
  );
  const { pages, size } = JSON.parse(stdout) as { pages: string[][]; size: number };
  // The fonts are in the file, so it's never a bare page.
  expect(size).toBeGreaterThan(5000);
  return pages;
}

// The line after a label, or undefined when the label isn't on the page.
const after = (page: string[], label: string) => (page.includes(label) ? page[page.indexOf(label) + 1] : undefined);

const COUPLE = { fullName: "Ada Vale", partnerFullName: "Ben Pike" };

test("both plans name the couple by the names that are filled in, with no stray &", async () => {
  for (const [answers, names] of [
    [COUPLE, "Ada Vale & Ben Pike"],
    [{ ...COUPLE, partnerFullName: "" }, "Ada Vale"],
    [{ partnerFullName: "Ben Pike" }, "Ben Pike"],
  ] as const) {
    const [dayCover, dayPage] = await drawn("weddings", answers);
    expect(dayCover).toEqual(["Julian Perez Photography", "Wedding Day Plan", names]);
    expect(after(dayPage, "Names")).toBe(names);
    const [filmsCover, filmsPage] = await drawn("wedding-films", answers);
    expect(filmsCover.slice(0, 2)).toEqual(["Julian Perez Photography", names]);
    expect(after(filmsPage, "Couple")).toBe(names);
  }
});

test("a time reads on the clock in both plans, and words that aren't a time stay as written", async () => {
  const day = await drawn("weddings", {
    ...COUPLE,
    ceremonyStartTime: "16:30",
    cocktailHourTime: "around five",
    receptionStartTime: "6pm",
    sunsetTime: "",
    sendoffTime: "00:15",
  });
  const timeline = day.find((page) => page[0] === "Timeline")!;
  // An unanswered time is left out.
  expect(timeline).toEqual([
    "Timeline",
    ...["Event", "Time"],
    ...["Ceremony", "4:30 PM"],
    ...["Cocktail hour", "around five"],
    ...["Reception", "6pm"],
    ...["Sendoff", "12:15 AM"],
    ...["Julian Perez Photography", "Timeline"],
  ]);
  const [, films] = await drawn("wedding-films", { ...COUPLE, gettingReadyTime: "11:05", ceremonyStartTime: "4pm" });
  expect(after(films, "Getting ready start")).toBe("11:05 AM");
  expect(after(films, "Ceremony start")).toBe("4pm");
  expect(films).not.toContain("Reception end");
  for (const text of [...day, films].flat()) expect(text).not.toMatch(/NaN|undefined/);
});

test("a plan without a time has no timeline page, and each plan signs its pages its own way", async () => {
  const day = await drawn("weddings", COUPLE);
  expect(day.map((page) => page[0])).not.toContain("Timeline");
  for (const page of day.slice(1)) expect(page.at(-2)).toBe("Julian Perez Photography");
  const [, films] = await drawn("wedding-films", COUPLE);
  expect(films.slice(-2)).toEqual(["Julian Perez Photography · Wedding Films", "Page 2"]);
});
