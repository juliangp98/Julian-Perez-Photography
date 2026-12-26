// The one comparison of a client's date and package with the project's own,
// read by everything that says the two differ. For the server: it asks which
// packages a service's questionnaire offers, which loads every form and price.

import { bundleNamed, isOwnPackage } from "./bundles";
import { formatEventDate } from "./field-format";
import { resolvePackageOptions } from "./questionnaires";

// A detail the client's answers give otherwise than the project does, both in
// words ("June 14, 2027").
export type DetailApart = { id: "eventDate" | "package"; wrote: string; says: string };

const APART_LABELS: Record<DetailApart["id"], string> = { eventDate: "date", package: "package" };

// The date and the package, where a project and its client's answers name two
// different ones. The day has one reading however it's written, and a name one
// in any case. Not told apart: a detail either side leaves blank, "Still
// deciding", a package on a booking's session (`session`), where the owner
// sets it, and one on a project whose own is a bundle, unless that bundle is
// its service's own package. A package its service's questionnaire doesn't
// offer was picked for another service, before the project's changed, so it
// isn't either, except in answers that just came (`justCame`).
export function detailsApart(
  answers: Readonly<Record<string, unknown>>,
  project: { eventDate?: string | null; package?: string | null; serviceType?: string | null; session?: boolean },
  { justCame = false }: { justCame?: boolean } = {},
): DetailApart[] {
  const given = (id: string): string => {
    const [one, more] = [answers[id]].flat();
    return typeof one === "string" && more === undefined ? one.trim() : "";
  };
  const packageCounts = (name: string): boolean => {
    if (project.session || name === "Still deciding") return false;
    const bundle = bundleNamed(project.package);
    if (bundle && !isOwnPackage(bundle, project.serviceType)) return false;
    return justCame || !project.serviceType || resolvePackageOptions(project.serviceType).includes(name);
  };
  const named = given("package");
  const pairs: DetailApart[] = [
    { id: "eventDate", wrote: formatEventDate(given("eventDate")), says: formatEventDate(project.eventDate) },
    { id: "package", wrote: packageCounts(named) ? named : "", says: project.package?.trim() ?? "" },
  ];
  return pairs.filter((d) => d.wrote && d.says && d.wrote.toLowerCase() !== d.says.toLowerCase());
}

// Each of them in the owner's words, a line each.
export function apartLines(apart: readonly DetailApart[]): string[] {
  return apart.map((d) => `They wrote ${d.wrote} for the ${APART_LABELS[d.id]}. The project still says ${d.says}.`);
}
