// A journal post that never was, or was taken down.

import LostPage from "@/components/marketing/LostPage";
import { lostPlaces } from "@/lib/closing-places";
import { journalHasPost } from "@/lib/content";

export default async function JournalPostNotFound() {
  return <LostPage places={lostPlaces(await journalHasPost(), "post")} />;
}
