// For what the site does once it has answered, when the right thing to do is
// nothing: asking the AI no second time. It leaves no trace to wait for, so the
// wait is for the read it decides by, and then for a whole assessment of
// another project to come and go, which takes far longer than the step from
// that read to the model would.

import { expect, type APIRequestContext } from "@playwright/test";
import { askedUntil } from "./asked";
import { patchProject, stampedAddress } from "./test-store";

// Runs `act` and waits for the site's full read of project `id`.
export function untilProjectRead(id: string, act: () => Promise<unknown>): Promise<void> {
  return askedUntil(
    act,
    (ask) => ask.startsWith("GET client_records?") && ask.includes("inquiry_message") && ask.includes(`id=eq.${id}`),
  );
}

// Assesses a project made for this, and answers how many questions that was.
export async function assessAnother(adminRequest: APIRequestContext): Promise<number> {
  const made = await adminRequest.post("/api/admin/create-project", {
    data: { email: stampedAddress("after answer"), clientName: "After Answer", serviceType: "weddings", force: true },
  });
  expect(made.status(), await made.text()).toBe(200);
  const { id } = (await made.json()) as { id: string };
  await patchProject(id, { inquiry_message: "Is a fall date open?" });
  // The answer's use doesn't matter here, only that it was asked and answered.
  await adminRequest.post("/api/admin/ai", { data: { projectId: id, kind: "triage" } });
  return 1;
}
