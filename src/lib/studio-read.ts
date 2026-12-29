// What the site does when Studio can't be read. Three outcomes are kept apart:
// - Studio isn't set up (a fresh clone, the tests): the code's own content.
// - Studio answered with nothing: the same, where the code has any.
// - The read failed, or had no answer in time: it's reported, once an hour for
//   each kind of content, and then it depends on who asked. A page about to be
//   stored throws, so Next keeps the last good page and tries again, and a
//   deploy stops with the live site as it is. Anything answered once (a page
//   drawn per visit, a form, the chat, an email) takes the code's content, so
//   nobody meets an error page and no form is refused. An older answer Next
//   still holds isn't a failure: it's handed over without a word.
//
// Never imported in the browser, which its page hands what it needs.

import { willConsumerServerCache, workUnitAsyncStorage } from "next/dist/server/app-render/work-unit-async-storage.external";
import { cache } from "react";
import { reportHourly } from "./report-rarely";
import { StudioUnread, isStudioUnread, type StudioKind } from "./studio-unread";

// The error as it's reported. A gateway's holds the whole address it was asked
// at, with the query in it, which is left out.
function plain(err: unknown): unknown {
  if (!(err instanceof Error) || !err.message.includes("?")) return err;
  const { name, message, cause } = err;
  return Object.assign(new Error(message.replace(/\?\S+/g, "?"), { cause }), { name });
}

// Runs a read of one kind of content. Any failure in it, an answer that makes
// no sense included, is reported and thrown as StudioUnread.
export async function studioRead<T>(kind: StudioKind, read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (err) {
    if (isStudioUnread(err)) throw err;
    await reportHourly(`Studio's ${kind} couldn't be read`, { tags: { route: "studio-read", stage: kind }, cause: plain(err) });
    throw new StudioUnread(kind, err);
  }
}

// Whether what's being made now will be stored and shown to later visitors, by
// Next's own test for it. That test isn't part of Next's public interface, so a
// spec holds an upgrade to it (studio-read.spec.ts), and without it the answer
// is no: the page is made from the code's content.
export function willBeStored(): boolean {
  try {
    return willConsumerServerCache(workUnitAsyncStorage.getStore()) === true;
  } catch {
    return false;
  }
}

// What a getter of Studio's content came to: `unread` says the value is the
// code's because the read failed, for whoever copies a figure into a record.
export type FromStudio<T> = { value: T; unread: boolean };

// A read with the code's own content behind it, made once for a page however
// many of its parts ask. `read` answers null or undefined when Studio has
// nothing to give.
export function fromStudio<T>(
  kind: StudioKind,
  read: () => Promise<T | null | undefined>,
  fallback: T,
): () => Promise<FromStudio<T>> {
  return cache(async () => {
    try {
      return { value: (await studioRead(kind, read)) ?? fallback, unread: false };
    } catch (err) {
      if (willBeStored()) throw err;
      return { value: fallback, unread: true };
    }
  });
}
