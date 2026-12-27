import { onStudio } from "./HideOnStudio";

// Where a page has the chat: in the corner, in the page itself on /faq, or
// nowhere, in the portal, the hub and Studio, and everywhere while there's no
// assistant to ask. Only the server knows that (`aiEnabled`), so the layout says.
export function chatPlace(path: string | null, assistant: boolean): "corner" | "page" | null {
  if (!assistant) return null;
  if (path === "/faq") return "page";
  const under = (parent: string) => path === parent || !!path?.startsWith(`${parent}/`);
  return onStudio(path) || under("/admin") || under("/portal") ? null : "corner";
}

// The heading over the one on /faq, which the phone menu's button goes to.
export const CHAT_ON_PAGE = "ask";
