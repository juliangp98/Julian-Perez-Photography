import { getSiteSettings } from "@/lib/content";
import ClosingLine from "./ClosingLine";

// The line every page of the portal ends with, with Julian's address as Studio
// has it. `writes` is a page with a box to write in.
export default async function PortalClosing({ writes = false }: { writes?: boolean }) {
  const { contactEmail } = await getSiteSettings();
  return <ClosingLine email={contactEmail} writes={writes} />;
}
