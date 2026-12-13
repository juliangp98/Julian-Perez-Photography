// The tabs of the admin's project page and Content page, in order, by their
// ?tab= value ("" for the first tab, which the page opens without one). The
// pages draw them, and the studio's sign-in return path (adminReturnPath in
// auth.ts) keeps a ?tab= only when it names one of them. Pure, with no imports,
// so the sign-in check stays light.

// A project's page: the Overview first.
export const PROJECT_TABS = [
  { key: "", label: "Overview" },
  { key: "call", label: "Call" },
  { key: "messages", label: "Messages" },
  { key: "links", label: "Links & files" },
  { key: "details", label: "Details" },
] as const;

// The Content page: the call guides first.
export const CONTENT_TABS = [
  { key: "", label: "Call guides" },
  { key: "emails", label: "Emails" },
  { key: "collections", label: "Collections" },
  { key: "copy", label: "Website copy" },
] as const;

// The Messages tab's thread filters (`?show=`), in the order the links show
// them. With none, or one that isn't here, the thread shows everything,
// events included. Sign-in keeps a known one (adminReturnPath in
// src/lib/auth.ts), and inShow in src/lib/message-visibility.ts says which
// rows each holds.
export const SHOW_KEYS = ["client", "julian", "others", "automatic", "attention"] as const;
export type ShowKey = (typeof SHOW_KEYS)[number];
export const SHOW_LABELS: Record<ShowKey, string> = {
  client: "From the client",
  julian: "From Julian",
  others: "Others",
  automatic: "Automatic",
  attention: "Needs attention",
};
