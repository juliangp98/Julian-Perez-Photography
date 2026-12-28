import { isUnder } from "@/lib/path-under";

// The parts of the site, told by the address alone. The client portal and the
// hub have a header of their own and neither the site's menu nor its footer
// (AreaMenu, SiteOnly), and Studio fills the window with a screen of its own.
export type Area = "site" | "portal" | "hub" | "studio";

export function areaOf(path: string | null): Area {
  if (isUnder(path, "/portal")) return "portal";
  if (isUnder(path, "/admin")) return "hub";
  return isUnder(path, "/studio") ? "studio" : "site";
}
