import { test, expect } from "@playwright/test";
import {
  displayToIso,
  formatBudget,
  formatClock,
  formatPhone,
  isCompletePhone,
  isoToDisplay,
  maskDate,
  monthYear,
  phoneLink,
  tidyPhone,
} from "../../src/lib/field-format";

// How the date, phone and budget boxes read what's typed, and the two short
// labels beside them (src/lib/field-format.ts), without a browser. Each value
// is typed a key at a time, as a person does, and put in whole, as a paste or
// a browser's autofill does. The boxes themselves are in inquire.spec.ts.

type Mask = (raw: string, before?: string) => string;

const typed = (mask: Mask, keys: string, from = "") => [...keys].reduce((value, key) => mask(value + key, value), from);
const pasted = (mask: Mask, text: string, over = "") => mask(text, over);
// Backspace at the end, `times` over: each value it leaves.
function backspaces(mask: Mask, value: string, times: number): string[] {
  const left: string[] = [];
  for (let i = 0; i < times; i++) left.push((value = mask(value.slice(0, -1), value)));
  return left;
}

test.describe("a date", () => {
  test("reads the same day typed or pasted: with slashes, digits alone, and the other ways a day is written", () => {
    for (const [text, box, day] of [
      ["06/07/2027", "06/07/2027", "2027-06-07"],
      ["6/7/2027", "6/7/2027", "2027-06-07"],
      ["6/17/2027", "6/17/2027", "2027-06-17"],
      ["12/5/2027", "12/5/2027", "2027-12-05"],
      ["06152027", "06/15/2027", "2027-06-15"],
      ["12252027", "12/25/2027", "2027-12-25"],
      ["11052027", "11/05/2027", "2027-11-05"],
      ["672027", "6/7/2027", "2027-06-07"],
      ["6152027", "6/15/2027", "2027-06-15"],
      // A slash says where the day ends.
      ["11/5/2027", "11/5/2027", "2027-11-05"],
      ["2027-06-07", "2027-06-07", "2027-06-07"],
      ["June 7, 2027", "June 7, 2027", "2027-06-07"],
    ]) {
      expect(typed(maskDate, text), text).toBe(box);
      expect(pasted(maskDate, text), text).toBe(box);
      expect(displayToIso(box), text).toBe(day);
    }
    // Pasted over another date, or filled in by the browser over one.
    expect(displayToIso(pasted(maskDate, "6/7/2027", "06/15/2027"))).toBe("2027-06-07");
    expect(pasted(maskDate, "06072027", "06/15/2027")).toBe("06/07/2027");
    expect(displayToIso(" 06-07-2027 ")).toBe("2027-06-07");
    // Left, the box shows the day in full.
    expect(isoToDisplay(displayToIso("6/7/2027"))).toBe("06/07/2027");
  });

  test("a two-digit year, half a date or a day that doesn't exist is never guessed at", () => {
    for (const text of ["6/7/27", "06/07/27", "060727", "06/07", "06", "6/7/", "02/30/2027", "13/01/2027", "2027", "June 2027", "soon"]) {
      expect(displayToIso(typed(maskDate, text)), text).toBe("");
      expect(displayToIso(pasted(maskDate, text)), text).toBe("");
    }
    expect(displayToIso("")).toBe("");
  });

  test("seven digits that are two days are never guessed at: 1152027 is January 15 as much as November 5", () => {
    for (const text of ["1152027", "1252027", "1072027", "1132027", "1292027"]) {
      expect(displayToIso(typed(maskDate, text)), text).toBe("");
      expect(displayToIso(pasted(maskDate, text)), text).toBe("");
      expect(displayToIso(text), text).toBe("");
    }
  });

  test("Backspace takes one character at a time, an automatic slash included, and typing on puts it back", () => {
    expect(backspaces(maskDate, "06/15/2", 7)).toEqual(["06/15/", "06/15", "06/1", "06/", "06", "0", ""]);
    expect(typed(maskDate, "152027", "06")).toBe("06/15/2027");
    // A slash taken out of the middle stays out.
    expect(maskDate("0615/2027", "06/15/2027")).toBe("0615/2027");
  });
});

test.describe("a phone number", () => {
  test("a US number gets its punctuation, typed or pasted, and loses a leading 1", () => {
    for (const text of ["7035550142", "703-555-0142", "(703) 555-0142", "703.555.0142", "17035550142", "1 703 555 0142"]) {
      expect(typed(formatPhone, text), text).toBe("(703) 555-0142");
      expect(pasted(formatPhone, text), text).toBe("(703) 555-0142");
      expect(isCompletePhone(text), text).toBe(true);
    }
    expect(pasted(formatPhone, "7035550199", "(703) 555-0142")).toBe("(703) 555-0199");
  });

  test("a number starting with +, an extension or anything else is left as typed", () => {
    for (const text of ["+44 20 7946 0958", "+1 703 555 0142", "+52 55 1234 5678", "(703) 555-0142 x12", "ask my planner"]) {
      expect(typed(formatPhone, text), text).toBe(text);
      expect(pasted(formatPhone, text), text).toBe(text);
    }
    // A digit too many isn't cut off.
    expect(pasted(formatPhone, "70355501423")).toBe("70355501423");
    expect(formatPhone("")).toBe("");
  });

  test("whole is 10 US digits, 11 with the 1, or 8 to 15 after a +", () => {
    for (const [text, whole] of [
      ["+4420794609", true],
      ["+44 20 7946 0958", true],
      ["+12345678", true],
      ["+1234567", false],
      ["+123456789012345", true],
      ["+1234567890123456", false],
      ["(703) 555-0142", true],
      ["1 (703) 555-0142", true],
      ["27035550142", false],
      ["442079460958", false],
      ["(703) 555-014", false],
      ["(703) 555-0142 x12", false],
      ["not yet", false],
      ["", false],
    ] as const) {
      expect(isCompletePhone(text), text).toBe(whole);
    }
  });

  test("left, a whole number is written out and the spaces around it go, and leaving it again changes nothing more", () => {
    for (const [text, tidy] of [
      ["(703) 555-0142 ", "(703) 555-0142"],
      ["(703) 5550142", "(703) 555-0142"],
      ["1 703 555 0142", "(703) 555-0142"],
      [" +44 20 7946 0958 ", "+44 20 7946 0958"],
      ["(703) 555-0142 x12", "(703) 555-0142 x12"],
      ["(703) 555-01 ", "(703) 555-01"],
      ["ask my planner", "ask my planner"],
      ["", ""],
    ]) {
      expect(tidyPhone(text), text).toBe(tidy);
      expect(tidyPhone(tidy), tidy).toBe(tidy);
    }
  });

  test("a link to call it: written one way with its whole address, or none for a number that isn't complete", () => {
    const us = { text: "(703) 555-0142", href: "tel:+17035550142" };
    for (const typed of ["7035550142", "703-555-0142", " (703) 555-0142 ", "703.555.0142", "1 703 555 0142", "+17035550142", "+1 (703) 555-0142"]) {
      expect(phoneLink(typed), typed).toEqual(us);
    }
    expect(phoneLink("+44 20 7946 0958")).toEqual({ text: "+44 20 7946 0958", href: "tel:+442079460958" });
    for (const none of [undefined, "", "  ", "555-0142", "(703) 555-014", "+1 703 555 014", "27035550142", "+4420", "(703) 555-0142 x12", "call the studio", "555-CALL-NOW"]) {
      expect(phoneLink(none), String(none)).toBeUndefined();
    }
  });

  test("Backspace takes one character at a time through the punctuation", () => {
    expect(backspaces(formatPhone, "(703) 555-0", 4)).toEqual(["(703) 555-", "(703) 555", "(703) 55", "(703) 5"]);
    expect(backspaces(formatPhone, "(703) 5", 3)).toEqual(["(703) ", "(703)", "(703"]);
    expect(backspaces(formatPhone, "(7", 1)).toEqual([""]);
  });
});

test("a budget gets its $ and commas only when it's an amount alone", () => {
  for (const [text, shown] of [
    ["3000", "$3,000"],
    ["$3000", "$3,000"],
    ["$ 3,000", "$3,000"],
    [" 2500 ", "$2,500"],
    ["1250.50", "$1,250.50"],
    ["0", "$0"],
    ["around 3000", "around 3000"],
    ["Not sure", "Not sure"],
    ["2500 to 3500", "2500 to 3500"],
    ["$2,500-$3,500", "$2,500-$3,500"],
    ["3k", "3k"],
    ["under $3,000", "under $3,000"],
    ["", ""],
  ]) {
    expect(formatBudget(text), text).toBe(shown);
    // Leaving the box again changes nothing more.
    expect(formatBudget(shown), shown).toBe(shown);
  }
});

test("a time reads on the clock, and anything that isn't a full time as written", () => {
  for (const [text, shown] of [
    ["16:30", "4:30 PM"],
    ["09:05", "9:05 AM"],
    ["00:00", "12:00 AM"],
    ["12:00", "12:00 PM"],
    ["23:59:00", "11:59 PM"],
    ["4:30", "4:30"],
    ["4:30 PM", "4:30 PM"],
    ["24:00", "24:00"],
    ["16:60", "16:60"],
    ["around 4", "around 4"],
    ["", ""],
  ]) {
    expect(formatClock(text), text).toBe(shown);
  }
});

test("a review's date reads as its month and year, and words that are only true today as nothing", () => {
  for (const [text, shown] of [
    ["September 2024", "September 2024"],
    ["Sept 2024", "September 2024"],
    ["may 2025", "May 2025"],
    ["2024-09-12", "September 2024"],
    ["September 12, 2024", "September 2024"],
    ["9/12/2024", "September 2024"],
    ["3 days ago", null],
    ["a month ago", null],
    ["2024", null],
    ["Fall 2024", null],
    ["", null],
  ] as const) {
    expect(monthYear(text), text).toBe(shown);
  }
});
