// What the thank-you's link to a matching questionnaire is built from: which
// forms match (bundleSiblings, over the groups in `questionnaires.ts`, which
// drive the in-form "related sessions" prompt too), and what each is called and
// may be handed (siblingForm). For the server: it reads whole forms, so the
// page and the submit route work it out and the form in the browser is told.

import { serviceNoun } from "./project-name";
import type { Field } from "./questionnaire-rules";
import { getQuestionnaire } from "./questionnaires";

export { bundleSiblings } from "./questionnaires";

// A form to go on to from another: the noun its link names it by, and the ids
// of the answers that go along.
export type SiblingForm = { noun: string; carries: string[] };

// Never carried, though both forms ask: the package and the date name this
// session's, not the other's, and "Related sessions" lists the other services.
const OWN_TO_EACH = new Set(["package", "eventDate", "bundleInterest"]);

// Whether an answer can ride in a link's address: an upload can't, and a
// contact detail never does, since logs keep addresses.
const rides = (f: Field): boolean => f.type !== "file" && !/email|phone/i.test(f.id) && !OWN_TO_EACH.has(f.id);

// The form of `to` as one of `from`'s links to it: it carries the answers to
// every question the two share, by the question's id, so nothing asked by both
// is typed twice.
export function siblingForm(from: string, to: string): SiblingForm {
  const riding = (slug: string) =>
    (getQuestionnaire(slug)?.sections ?? []).flatMap((s) => s.fields.filter(rides).map((f) => f.id));
  const asked = new Set(riding(from));
  return { noun: serviceNoun(to) ?? to, carries: [...new Set(riding(to))].filter((id) => asked.has(id)) };
}
