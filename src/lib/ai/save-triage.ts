// Saves an inquiry's assessment on its project, for the project page to show
// and the draft reply to be steered by. The one way the inquiry form's
// assessment is saved, in time or after the visitor has their answer.

import "server-only";
import { getClientFull, saveAiResult } from "@/lib/clients";
import { aiBasis, isCurrent } from "@/lib/ai/project-context";
import type { InquiryTriage } from "@/lib/triage";

// Saved only while the project's inquiry is still the message assessed, and
// never over an assessment already made of it, which may be one Julian asked
// for himself. A project made a moment ago for this message (`justMade`) can
// hold neither, so it isn't read first.
export async function saveTriage(
  projectId: string,
  message: string,
  triage: InquiryTriage,
  { justMade = false }: { justMade?: boolean } = {},
): Promise<void> {
  if (!justMade) {
    const project = await getClientFull(projectId);
    if (!project || aiBasis(project.inquiryMessage) !== aiBasis(message)) return;
    if (isCurrent(project.aiResults?.triage, message)) return;
  }
  await saveAiResult(projectId, "triage", { result: triage, at: new Date().toISOString(), basis: aiBasis(message) });
}
