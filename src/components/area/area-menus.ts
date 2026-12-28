import type { MenuPlace } from "@/components/marketing/nav/menu-data";

// The portal's own pages and the hub's, as their headers name them.

// The width their words stand in a row from (Tailwind's `md`). They're fewer
// than the site's, so that's a narrower window than its menu needs.
export const AREA_WIDE = "(min-width: 48rem)";

export type AreaMenuData = {
  // The sign-in page, whose header is the name alone.
  signIn: string;
  signOut: string;
  // Where the name leads: a client back to the site, Julian to his projects.
  home: string;
  places: MenuPlace[];
  // A way to the site beside Sign out, where the name doesn't lead there.
  viewSite?: boolean;
};

// `galleries` is Pic-Time's address, from Studio. A client's galleries open
// there directly, since the page with both doors leads back here by the other.
export const areaMenus = (galleries: string): Record<"portal" | "hub", AreaMenuData> => ({
  portal: {
    signIn: "/portal",
    signOut: "/portal/logout",
    home: "/",
    places: [
      { href: "/portal/dashboard", label: "Your projects", also: ["/portal/projects", "/portal/bookings"] },
      { href: galleries, label: "Galleries", external: true },
    ],
  },
  hub: {
    signIn: "/admin",
    signOut: "/admin/logout",
    home: "/admin/projects",
    places: [
      { href: "/admin/projects", label: "Projects" },
      { href: "/admin/content", label: "Content" },
      { href: "/admin/links", label: "Links" },
    ],
    viewSite: true,
  },
});
