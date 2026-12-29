// A call's page at Square as the chat shows it: under the call's name, and never
// as its own long address, which says nothing and fills a phone. The assistant is
// given the address and writes it out, so its reply is put right here, on the
// server, where the calls' addresses are known. Pure.

type Call = { title: string; href: string };

const literal = (text: string) => text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

// The reply with each of these addresses as a link the chat draws,
// "[Discovery call](https://...)". Words the assistant gave a link of its own
// stay, unless they're an address too.
export function callsByName(reply: string, calls: readonly Call[]): string {
  return calls.reduce((text, { title, href }) => {
    // One cleared in Studio reads as null.
    if (!href?.trim()) return text;
    // A link of its own, one in angle brackets, or the address alone, whole.
    const written = new RegExp(`\\[([^\\]]*)\\]\\(${literal(href)}\\)|<${literal(href)}>|${literal(href)}(?![\\w/?#=&-])`, "g");
    return text.replace(written, (_, words?: string) => `[${words && !/https?:/.test(words) ? words : title}](${href})`);
  }, reply);
}
