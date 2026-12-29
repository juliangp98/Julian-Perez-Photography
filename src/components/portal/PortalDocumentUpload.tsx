"use client";

// Client-portal document upload: the shared UploadButton sends the file to
// Vercel Blob, then it is linked to the project through
// /api/portal/attach-document under the chosen kind, and the page refreshes to
// list it. A file that couldn't be linked says why beside the button, and the
// kind stays chosen. With no answer it may be listed already, and picking it
// again would list it twice, so the line says to look first (`once`). One that
// didn't go up at all can be sent again as it is (UploadButton), under another
// kind if that was wrong. It asks what the file is before it opens the picker,
// and asks again for the next one, so a venue map isn't filed as something else.

import { useState } from "react";
import { useRouter } from "next/navigation";
import Select from "@/components/ui/fields/Select";
import UploadButton from "@/components/ui/UploadButton";
import FormStatus, { lineCleared } from "@/components/ui/FormStatus";
import { CLIENT_DOCUMENT_TYPES } from "@/lib/labels";
import { postJson } from "@/lib/post-json";
import { UPLOAD_WORDS } from "@/lib/uploads";

// The kind's label, what its box says until one is chosen, and what's asked again
// when a file is about to be picked without one.
const ASK = "What is it?";

type Status = "idle" | "uploading" | "done" | "error";

export default function PortalDocumentUpload({
  projectId,
}: {
  projectId: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");
  const [kind, setKind] = useState("");
  // The line is about a file that isn't listed, rather than what's asked.
  const failed = status === "error" && error !== ASK;

  async function attach(file: { url: string; name: string }) {
    const sent = await postJson(
      "/api/portal/attach-document",
      { projectId, url: file.url, label: file.name, ...(kind ? { type: kind } : {}) },
      { fallback: UPLOAD_WORDS.failed, typed: false, once: "portal" },
    );
    if (!sent.ok) {
      setError(sent.error);
      setStatus("error");
      return;
    }
    setStatus("done");
    setKind("");
    router.refresh();
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2.5">
      <Select
        density="compact"
        value={kind}
        onChange={(e) => {
          setKind(e.target.value);
          if (!failed) setStatus("idle");
        }}
        disabled={status === "uploading"}
        aria-label={ASK}
      >
        <option value="" disabled>
          {ASK}
        </option>
        {CLIENT_DOCUMENT_TYPES.map((o) => (
          <option key={o.value} value={o.value}>
            {o.label}
          </option>
        ))}
      </Select>
      <UploadButton
        projectId={projectId}
        variant="main"
        size="sm"
        failed={failed}
        ready={() => {
          if (kind) return true;
          setStatus("idle");
          void lineCleared().then(() => {
            setError(ASK);
            setStatus("error");
          });
          return false;
        }}
        onStart={() => setStatus("uploading")}
        onUploaded={attach}
        onError={(words) => {
          setError(words);
          setStatus("error");
        }}
      >
        Upload a document
      </UploadButton>
      <FormStatus
        state={status === "done" ? "ok" : status}
        ok="Uploaded!"
        error={error}
      />
    </div>
  );
}
