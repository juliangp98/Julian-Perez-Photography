// The family photos a wedding's answers ask for, one line each: the couple with
// each side's parents, siblings and grandparents, then any groupings they wrote
// themselves. The Wedding Day Plan and the shoot plan list the same ones. None
// when they want no formal family photos. Pure.

import { firstName } from "./first-name";

export function familyGroupings(answers: Readonly<Record<string, unknown>>): string[] {
  const said = (id: string) => (typeof answers[id] === "string" ? (answers[id] as string) : "");
  const lines = (id: string) =>
    said(id)
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean);
  if (said("familyPortraitsPlanned") === "No formal family portraits") return [];
  const sides = [
    { name: firstName(said("fullName")) ?? "Partner 1", parents: said("brideParentsNames"), siblings: said("brideSiblingsNames") },
    { name: firstName(said("partnerFullName")) ?? "Partner 2", parents: said("groomParentsNames"), siblings: said("groomSiblingsNames") },
  ];
  return [
    ...sides.flatMap(({ name, parents }) => (parents ? [`Couple with ${parents}`, `${name} with ${parents}`] : [])),
    ...(sides.every(({ parents }) => parents) ? ["Couple with both sets of parents"] : []),
    ...sides.flatMap(({ name, siblings }) => (siblings ? [`Couple with ${name}'s siblings (${siblings})`] : [])),
    ...lines("grandparentsNames").map((line) => `Couple with ${line}`),
    ...lines("additionalFamilyGroupings"),
  ];
}
