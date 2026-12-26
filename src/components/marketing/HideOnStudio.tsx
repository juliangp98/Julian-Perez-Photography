"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";

// Whether an address is Studio's, which fills the whole window with a screen of
// its own: the site's menu and footer would take room from it, and the menu
// would sit over its panels. A mistyped /studios is a page of the site's.
export const onStudio = (path: string | null) => path === "/studio" || !!path?.startsWith("/studio/");

// Leaves out, on Studio's pages, what the layout puts on every page. A layout
// isn't told which address it's drawn for, and a client component is. What's
// inside is still drawn by the server alone.
export default function HideOnStudio({ children }: { children: ReactNode }) {
  return onStudio(usePathname()) ? null : children;
}
