"use client";

import Button from "@/components/ui/Button";
import { openCompose } from "@/components/admin/ComposeBar";

// "Reply" on the row the owner's reply would answer (replyTarget): opens the
// compose bar for a reply, with its text box focused. It changes no address,
// so the filter and any hand-off stay, and it never touches a kept email.
export default function ReplyButton() {
  return (
    <Button size="sm" variant="secondary" onClick={() => openCompose({ reply: true })}>
      Reply
    </Button>
  );
}
