"use client";

// Client-portal document upload: the shared UploadButton sends the file to
// Vercel Blob, then it is linked to the project through
// /api/portal/attach-document under the chosen kind, and the page refreshes to
// list it. A file that couldn't be linked says why beside the button, and the
// kind stays chosen. With no answer it may be listed already, and picking it
// again would list it twice, so the line says to look first (`once`).

import { useState } from "react";
import { useRouter } from "next/navigation";
import Select from "@/components/ui/fields/Select";
import UploadButton from "@/components/ui/UploadButton";
import FormStatus from "@/components/ui/FormStatus";
import { CLIENT_DOCUMENT_TYPES } from "@/lib/labels";
import { postJson } from "@/lib/post-json";
import { UPLOAD_WORDS } from "@/lib/uploads";

type Status = "idle" | "uploading" | "done" | "error";

export default function PortalDocumentUpload({
  projectId,
}: {
  projectId: string;
}) {
  const router = useRouter();
  const [status, setStatus] = useState<Status>("idle");
  const [error, setError] = useState("");
  // Opens on "General", the catch-all kind.
  const [kind, setKind] = useState("other");

  async function attach(file: { url: string; name: string }) {
    const sent = await postJson(
      "/api/portal/attach-document",
      { projectId, url: file.url, label: file.name, type: kind },
      { fallback: UPLOAD_WORDS.failed, typed: false, once: "portal" },
    );
    if (!sent.ok) {
      setError(sent.error);
      setStatus("error");
      return;
    }
    setStatus("done");
    router.refresh();
  }

  return (
    <div className="mt-3 flex flex-wrap items-center gap-x-3 gap-y-2.5">
      <Select
        density="compact"
        value={kind}
        onChange={(e) => setKind(e.target.value)}
        disabled={status === "uploading"}
        aria-label="Document type"
      >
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
