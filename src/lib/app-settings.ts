// Small values the site keeps for itself in app_settings (service-role only):
// the AI model choice, the state of each automation the owner last heard of,
// so he hears when one changes rather than every day it doesn't, the day each
// daily email last went, and the file cleanup's mode and notes.

import "server-only";
import { createHash } from "node:crypto";
import * as Sentry from "@sentry/nextjs";
import { db, isClientsStoreConfigured } from "@/lib/clients";
import { getSiteSettings } from "@/lib/content";
import { deliversAsAddressed, EmailError, sendEmail } from "@/lib/email/send";
import { ownerAddress } from "@/lib/email/notify";
import { TransientError, withRetry } from "@/lib/retry";

// Every key is stored under APP_SETTINGS_PREFIX, which only the e2e suite
// sets: each run against the shared test store keeps its own values, so one
// run's daily job never moves another's. Unset, a key is stored as given.
const keyOf = (key: string) => `${process.env.APP_SETTINGS_PREFIX ?? ""}${key}`;

export async function getSetting<T>(key: string): Promise<T | null> {
  if (!isClientsStoreConfigured()) return null;
  const { data, error } = await db().from("app_settings").select("value").eq("key", keyOf(key)).maybeSingle();
  if (error) throw error;
  return (data?.value as T | undefined) ?? null;
}

export async function setSetting(key: string, value: unknown): Promise<void> {
  if (!isClientsStoreConfigured()) return;
  const { error } = await db()
    .from("app_settings")
    .upsert({ key: keyOf(key), value, updated_at: new Date().toISOString() });
  if (error) throw error;
}

// What the owner last heard of an automation, and when that was recorded.
type ToldState = { ok: boolean; summary: string; at?: string };

// Emails the owner when `state` differs from the last one he heard of for
// `key`, which `message` gets the summary of (null when there was none). The
// first state seen is recorded quietly unless it's a problem.
//
// A state counts as heard only once its email has gone. One that failed is
// still owed, so the next check sends it, saying what changed since he last
// heard. The send's key comes from that last state, so two checks at once, or
// a send whose answer was lost, make one email. A build whose mail goes to the
// safety recipient instead records nothing and takes no key: the live site
// still has him to tell. Never throws: a notice is a side effect of whatever
// just ran.
export async function noteOwnerOnChange(
  key: string,
  state: { ok: boolean; summary: string },
  message: (lastHeard: string | null) => { subject: string; text: string },
): Promise<void> {
  try {
    const settingKey = `notice:${key}`;
    const heard = await getSetting<ToldState>(settingKey);
    if (heard?.summary === state.summary) return;
    const record = () => setSetting(settingKey, { ...state, at: new Date().toISOString() } satisfies ToldState);
    if (!heard && state.ok) return await record();

    const settings = await getSiteSettings();
    const live = deliversAsAddressed();
    const change = JSON.stringify([heard?.summary, heard?.at, state.summary]);
    try {
      await sendEmail({
        to: ownerAddress(settings),
        ...message(heard?.summary ?? null),
        sender: "site",
        ...(live && {
          idempotencyKey: `notice-${key}/${createHash("sha256").update(change).digest("hex")}`,
          mayRepeat: true,
        }),
      });
    } catch (err) {
      // Resend took this change's email before, worded another way: it went.
      if (!(err instanceof EmailError && err.reason === "already-sent")) throw err;
    }
    // Tried again when it fails, since the next check would tell him twice.
    if (live) {
      await withRetry(() =>
        record().catch((err) => {
          throw new TransientError(`Recording ${settingKey} failed: ${(err as Error)?.message}`);
        }),
      );
    }
  } catch (err) {
    Sentry.captureException(err, { tags: { route: "owner-notice", stage: key }, level: "warning" });
  }
}

// Claims a studio day for something done once a day (`name:<day>`): true for
// the first claim, false when that day is already taken. A plain insert, so
// two runs at once can't both win. Earlier days' claims are cleared after a
// claim; a failure there is only reported. Throws when the store can't answer.
export async function claimDay(name: string, day: string): Promise<boolean> {
  const key = keyOf(`${name}:${day}`);
  const { error } = await db().from("app_settings").insert({ key, value: true });
  if (error) {
    if (error.code === "23505") return false;
    throw new Error(`Claiming ${key} failed: ${error.message}`);
  }
  const pruned = await db().from("app_settings").delete().like("key", keyOf(`${name}:%`)).lt("key", key);
  if (pruned.error) {
    Sentry.captureException(new Error(`Clearing earlier ${name} claims failed: ${pruned.error.message}`), {
      tags: { route: "app-settings", stage: "prune" },
      level: "warning",
    });
  }
  return true;
}

// Gives a claimed day back, so a later run can try again.
export async function releaseDay(name: string, day: string): Promise<void> {
  const { error } = await db().from("app_settings").delete().eq("key", keyOf(`${name}:${day}`));
  if (error) throw new Error(`Releasing ${name}:${day} failed: ${error.message}`);
}
