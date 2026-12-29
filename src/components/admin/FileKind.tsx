// What a file on the Files tab is, for the kinds a client chooses from. As with
// the project's status, a new pick waits for Save, so moving through the list by
// keyboard changes nothing, and it stays picked while it saves and when it
// couldn't be. The box follows a kind that changed elsewhere.

import { useState } from "react";
import Button from "@/components/ui/Button";
import Select from "@/components/ui/fields/Select";
import { CLIENT_DOCUMENT_TYPES } from "@/lib/labels";

export default function FileKind({
  label,
  kind,
  saving,
  save,
}: {
  // The file's name.
  label: string;
  kind: string;
  saving: boolean;
  // Saves a kind, and answers whether it did.
  save: (kind: string) => Promise<boolean>;
}) {
  const [picked, setPicked] = useState(kind);
  // What's saved: the page's, or a pick just saved that the page is about to
  // come back with.
  const [saved, setSaved] = useState(kind);
  const [seen, setSeen] = useState(kind);
  if (kind !== seen) {
    setSeen(kind);
    setSaved(kind);
    setPicked(kind);
  }
  return (
    <div className="flex max-w-full min-w-0 flex-wrap items-center gap-x-4 gap-y-1 max-sm:mt-1.5 print:hidden">
      <Select density="compact" aria-label={`What ${label} is`} value={picked} disabled={saving} onChange={(e) => setPicked(e.target.value)}>
        {CLIENT_DOCUMENT_TYPES.map((t) => (
          <option key={t.value} value={t.value}>
            {t.label}
          </option>
        ))}
      </Select>
      {picked !== saved && (
        <Button
          variant="main"
          size="sm"
          loading={saving}
          loadingLabel="Saving…"
          aria-label={saving ? undefined : `Save what ${label} is`}
          onClick={async () => {
            if (await save(picked)) setSaved(picked);
          }}
        >
          Save
        </Button>
      )}
    </div>
  );
}
