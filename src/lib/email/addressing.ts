// Who a send is addressed to, as its payload names them. To is one address
// as a string and several as a list, so a send to one person carries the
// same payload (and the same idempotency hash) whether its caller passed a
// string or a one-item list. Cc is left out when empty, so a send with no Cc
// is unchanged. Under the safety redirect (a preview deploy or a local server
// with real keys, src/lib/email/send.ts), the send goes to the redirect
// address alone, Cc and Bcc dropped, and its subject names who it was for:
// "[preview → <to>; cc <cc>] …". Pure: the redirect is passed in, and no
// setting is read here.

export type Addressable = {
  to: string | string[];
  cc?: string | string[];
  bcc?: string | string[];
  subject: string;
};

export type Addressed = {
  to: string | string[];
  cc?: string[];
  bcc?: string | string[];
  subject: string;
};

const list = (value: string | string[] | undefined) =>
  [value ?? []].flat().map((a) => a.trim()).filter(Boolean);

export function addressed(email: Addressable, redirect: string | null): Addressed {
  const to = list(email.to);
  const cc = list(email.cc);
  if (redirect) {
    const named = `${to.join(", ")}${cc.length ? `; cc ${cc.join(", ")}` : ""}`;
    return { to: redirect, subject: `[preview → ${named}] ${email.subject}` };
  }
  return {
    to: to.length === 1 ? to[0] : to,
    ...(cc.length ? { cc } : {}),
    ...(email.bcc && list(email.bcc).length ? { bcc: email.bcc } : {}),
    subject: email.subject,
  };
}
