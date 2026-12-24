import { expect, test } from "@playwright/test";
import { newestPlan, withNewestPlan } from "../../src/lib/plan-pdfs";

// Which of a project's plan PDFs its portal page and its Overview show, as
// answers sent again each add one. Without a browser; the pages themselves
// are in earlier-answers.spec.ts.

const contract = { id: "c", type: "contract", uploadedAt: "2027-06-09T12:00:00.000Z" };
const plan = (id: string, uploadedAt?: string) => ({ id, type: "questionnaire-pdf", uploadedAt });

test("only the newest plan PDF is shown, with every other link and file where it was", () => {
  const june1 = plan("june 1", "2027-06-01T12:00:00.000Z");
  const june3 = plan("june 3", "2027-06-03T12:00:00.000Z");
  for (const documents of [
    [june1, contract, june3],
    [june3, contract, june1],
  ]) {
    expect(newestPlan(documents)).toBe(june3);
    expect(withNewestPlan(documents)).toEqual(documents.filter((d) => d !== june1));
  }
  expect(newestPlan([contract])).toBeUndefined();
  expect(withNewestPlan([contract])).toEqual([contract]);
  expect(withNewestPlan([])).toEqual([]);
});

test("a plan with no time kept is older than any with one, and of two alike the later in the list is newer", () => {
  const dated = plan("dated", "2027-06-01T12:00:00.000Z");
  expect(newestPlan([dated, plan("undated")])).toBe(dated);
  expect(newestPlan([plan("undated"), dated])).toBe(dated);
  const [first, second] = [plan("first"), plan("second")];
  expect(newestPlan([first, second])).toBe(second);
  expect(withNewestPlan([first, contract, second])).toEqual([contract, second]);
});
