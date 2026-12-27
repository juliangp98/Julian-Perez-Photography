// "Planning something more?" on a service's page: questions that send a visitor
// to another service's page, or to a package further down this one. Julian
// writes the question and a line under it, and picks where it leads. The link's
// words are that page's or that package's own name, so they can't go stale.
//
// Until a service has any, the older note (`comboNote`) stands in their place,
// with the links typed into it. Pure, and it imports by relative path only, so a
// spec reads it without the site.

import type { Guide, ServiceCategory } from "./types";

// A row as the page draws it.
export type GuideRow = {
  question: string;
  line: string;
  label: string;
  href: string;
  // Down this page, and not to another.
  here: boolean;
};

// The place of a package on its service's page, by its name.
export const packageId = (name: string) =>
  `package-${name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-|-$/g, "")}`;

type Page = Pick<ServiceCategory, "slug" | "title" | "hidden">;
type Asking = Pick<ServiceCategory, "guides" | "packages">;

const samePackage = (a: string, b: string) => packageId(a) === packageId(b);

// Where a row leads, or why it leads nowhere: its service is hidden or gone, or
// no package here has that name.
function where(guide: Guide, { packages }: Asking, services: readonly Page[]): GuideRow | string {
  const { question, line } = guide;
  const wanted = guide.package?.trim();
  if (guide.service != null) {
    const page = services.find(({ slug }) => slug === guide.service);
    if (!page || page.hidden) return `it leads to ${page ? page.title : "a service"}, which isn't on the site`;
    return { question, line, label: page.title, href: `/services/${page.slug}`, here: false };
  }
  if (!wanted) return "it leads nowhere yet";
  const found = (packages ?? []).find(({ name }) => samePackage(name, wanted));
  if (!found) return `no package there is called ${wanted}`;
  return { question, line, label: found.name.trim(), href: `#${packageId(found.name)}`, here: true };
}

// The rows a page shows. `services` is every service on the site.
export const guideRows = (service: Asking, services: readonly Page[]): GuideRow[] =>
  (service.guides ?? []).flatMap((guide) => {
    const row = where(guide, service, services);
    return typeof row === "string" ? [] : [row];
  });

// The older note, only while the list in Studio is empty. One whose every row
// leads nowhere isn't, so it doesn't bring the note back.
export const olderNote = ({ guides, comboNote }: Pick<ServiceCategory, "guides" | "comboNote">) =>
  guides?.length ? undefined : comboNote || undefined;

// The rows left off a page on the site, a line each, for the hub. `services` is
// all of them, hidden ones too.
export const guidesToCheck = (services: readonly (Page & Asking)[]): string[] =>
  services
    .filter((service) => !service.hidden)
    .flatMap((service) =>
      (service.guides ?? []).flatMap((guide) => {
        const row = where(guide, service, services);
        return typeof row === "string" ? [`On the ${service.title} page, “${guide.question}” is left off: ${row}.`] : [];
      }),
    );
