// An address no route matches, or one whose page called `notFound()`.

import LostPage from "@/components/marketing/LostPage";
import { lostPlaces } from "@/lib/closing-places";
import { journalHasPost } from "@/lib/content";

export default async function NotFound() {
  return <LostPage places={lostPlaces(await journalHasPost(), "page")} />;
}
