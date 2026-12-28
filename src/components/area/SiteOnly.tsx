"use client";

import { usePathname } from "next/navigation";
import type { ReactNode } from "react";
import { areaOf } from "./area-of";

// Leaves out, in the portal, the hub and Studio, what the layout puts on every
// page. A layout isn't told which address it's drawn for, and a client component
// is. What's inside is still drawn by the server alone.
export default function SiteOnly({ children }: { children: ReactNode }) {
  return areaOf(usePathname()) === "site" ? children : null;
}
