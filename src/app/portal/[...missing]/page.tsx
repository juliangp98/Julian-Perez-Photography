import type { Metadata } from "next";
import { notFound } from "next/navigation";

// Any address here that no page answers. Next sends one to the site's own missing
// page unless a page takes it and says so, and this area's (not-found.tsx) keeps
// its header.
export const metadata: Metadata = {
  title: "Page not found",
  robots: { index: false, follow: false },
};

export default function MissingPage() {
  notFound();
}
