// What a prompt never needs of a text a client wrote: how to reach them. Pure,
// so a prompt built in a file the specs load can use it.

import { withoutMarkers } from "@/lib/email/link-markers";

// Text a client wrote, with email addresses, links and phone numbers taken out
// (a model never needs them), and no run of brackets left to form a link
// marker (withoutMarkers).
export function withoutContacts(text: string): string {
  return withoutMarkers(
    text
      .replace(/[\w.+-]+@[\w-]+\.[\w.-]+/g, "[email]")
      .replace(/https?:\/\/\S+/g, "[link]")
      .replace(/(\+?1[\s.-]?)?\(?\d{3}\)?[\s.-]?\d{3}[\s.-]?\d{4}/g, "[phone]"),
  );
}
