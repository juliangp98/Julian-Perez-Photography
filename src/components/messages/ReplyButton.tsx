"use client";

import Button from "@/components/ui/Button";
import { openCompose } from "@/components/admin/ComposeBar";

// "Reply" on the row the owner's reply would answer (replyTarget): opens the
// compose bar for a reply, with its text box focused. It changes no address,
// so the filter and any hand-off stay, and it never touches a kept email. On
// a booking's session whose answer is held by another session, it's a link
// to that session's Compose (`href`), so one answer goes from one session.
export default function ReplyButton({ href }: { href?: string }) {
  if (href) {
    return (
      <Button href={href} size="sm" variant="secondary">
        Reply
      </Button>
    );
  }
  return (
    <Button size="sm" variant="secondary" onClick={() => openCompose({ reply: true })}>
      Reply
    </Button>
  );
}
