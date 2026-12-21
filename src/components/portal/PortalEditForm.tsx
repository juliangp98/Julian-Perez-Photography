"use client";

// Limited client-portal edits. Draws and posts only the fields the reader may
// edit (`fields`, clientEditableFor in src/lib/clients.ts): the partner gets no
// phone field and posts no phone, and the partner's name field, being their
// own, reads "Your name". /api/portal/update enforces the same list and the
// session. On success, refreshes the server component so the new values
// render. `scope` suffixes every field's id, so a booking page with a form
// per session keeps each label on its own field.

import { useState } from "react";
import { useRouter } from "next/navigation";
import TextField from "@/components/ui/fields/TextField";
import PhoneField from "@/components/ui/fields/PhoneField";
import NumberField from "@/components/ui/fields/NumberField";
import Button from "@/components/ui/Button";
import FormStatus from "@/components/ui/FormStatus";
import { formatPhone } from "@/lib/field-format";
import type { ClientEditableKey, MatchedBy } from "@/lib/clients";

type Initial = {
  phone?: string;
  partnerName?: string;
  guestCount?: number;
  projectName?: string;
};
type Status = "idle" | "saving" | "saved" | "error";

export default function PortalEditForm({
  projectId,
  initial,
  namePlaceholder,
  fields,
  as = "client",
  scope,
}: {
  projectId: string;
  initial: Initial;
  namePlaceholder?: string;
  // The fields this reader may edit.
  fields: readonly ClientEditableKey[];
  // Which of the couple is editing.
  as?: MatchedBy;
  // A suffix for the field ids; none on the project page.
  scope?: string;
}) {
  const shows = (k: ClientEditableKey) => fields.includes(k);
  const fieldId = (id: string) => (scope ? `${id}-${scope}` : id);
  const router = useRouter();
  const [phone, setPhone] = useState(() => formatPhone(initial.phone ?? ""));
  const [partnerName, setPartnerName] = useState(initial.partnerName ?? "");
  const [guestCount, setGuestCount] = useState(
    initial.guestCount != null ? String(initial.guestCount) : "",
  );
  const [projectName, setProjectName] = useState(initial.projectName ?? "");
  const [status, setStatus] = useState<Status>("idle");

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    setStatus("saving");
    try {
      const res = await fetch("/api/portal/update", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          projectId,
          phone: shows("phone") ? phone : undefined,
          partnerName: shows("partnerName") ? partnerName : undefined,
          guestCount: !shows("guestCount") || guestCount === "" ? undefined : Number(guestCount),
          projectName: shows("projectName") ? projectName : undefined,
        }),
      });
      if (!res.ok) throw new Error("save failed");
      setStatus("saved");
      router.refresh();
    } catch {
      setStatus("error");
    }
  }

  return (
    <form onSubmit={submit} className="space-y-5">
      {shows("projectName") && (
        <TextField
          id={fieldId("pf-name")}
          label={
            <>
              Project name{" "}
              <span className="font-normal text-muted">
                (leave blank for the default)
              </span>
            </>
          }
          value={projectName}
          onChange={setProjectName}
          placeholder={namePlaceholder}
        />
      )}
      <div className="grid sm:grid-cols-2 gap-5">
        {shows("phone") && <PhoneField id={fieldId("pf-phone")} value={phone} onChange={setPhone} />}
        {shows("partnerName") && (
          <TextField
            id={fieldId("pf-partner")}
            label={as === "partner" ? "Your name" : "Partner name"}
            value={partnerName}
            onChange={setPartnerName}
            autoComplete="name"
          />
        )}
        {shows("guestCount") && (
          <NumberField
            id={fieldId("pf-guests")}
            label="Guest count"
            value={guestCount}
            onChange={setGuestCount}
          />
        )}
      </div>
      <div className="flex items-center gap-4">
        <Button
          type="submit"
          size="lg"
          loading={status === "saving"}
          loadingLabel="Saving…"
        >
          Save changes
        </Button>
        <FormStatus
          state={status === "saved" ? "ok" : status}
          ok="Saved. Thank you!"
          error="Couldn’t save. Try again."
        />
      </div>
    </form>
  );
}
