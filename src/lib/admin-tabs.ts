// The tabs of the admin's project page and Content page, in order, by their
// ?tab= value ("" for the first tab, which the page opens without one). The
// pages draw them, and the studio's sign-in return path (adminReturnPath in
// auth.ts) keeps a ?tab= only when it names one of them. Pure, with no imports.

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
