// What the email drafter learns Julian's voice from: the emails he sends
// (listOwnerWriting in src/lib/messages.ts), and the ones he added himself on
// the Content page (voice_examples), which are stored with the names and
// details already out. Also whether it learns at all, and how much of its
// drafts he keeps. Server-only.

import "server-only";
import { getSetting, setSetting } from "@/lib/app-settings";
import { ownWords } from "@/lib/ai/own-words";
import { VOICE_KIND_KEYS, voiceKindOf, type VoiceKind } from "@/lib/ai/voice-kinds";
import { exampleOf, type VoiceRow } from "@/lib/ai/voice-samples";
import { db, isClientsStoreConfigured, isRecordId } from "@/lib/clients";
import { listKeptShares, listOwnerWriting, skipForVoice } from "@/lib/messages";
import { missingTable } from "@/lib/missing-column";

const TABLE = "voice_examples";
const LEARNING_KEY = "voice-learning";
// The most added examples read. He picks each one by hand, so this is far
// past what he'd keep.
const ADDED_LIMIT = 200;
// How many of the latest drafts the share he keeps is worked out over.
const KEPT_OVER = 6;

// Whether drafts learn from his emails: on until he turns it off.
export async function voiceLearning(): Promise<boolean> {
  return (await getSetting<boolean>(LEARNING_KEY)) !== false;
}
export const setVoiceLearning = (on: boolean) => setSetting(LEARNING_KEY, on);

// The emails he added, newest first. None before the table exists.
async function listAdded(): Promise<VoiceRow[]> {
  if (!isClientsStoreConfigured()) return [];
  const { data, error } = await db()
    .from(TABLE)
    .select("id, kind, text:body, at:added_at")
    .order("added_at", { ascending: false })
    .limit(ADDED_LIMIT);
  if (missingTable(error, /\bvoice_examples\b/)) return [];
  if (error) throw error;
  type Row = { id: string; kind: string; text: string; at: string };
  return ((data as Row[] | null) ?? []).map(({ id, kind, text, at }) => ({
    id,
    source: "added",
    text,
    names: [],
    kind: VOICE_KIND_KEYS.find((k) => k === kind),
    at,
  }));
}

// Everything a draft can learn from: what he sent first, so his newest
// emails take over from the ones he added.
export async function listVoiceRows(excludeIds: readonly string[] = []): Promise<VoiceRow[]> {
  const [sent, added] = await Promise.all([listOwnerWriting(excludeIds), listAdded()]);
  return [...sent, ...added];
}

// What a pasted email would teach: his own text without what it quotes, with
// the names and details out. Null when that's too short, or not in English.
export function exampleFrom(pasted: string): string | null {
  return exampleOf({ text: ownWords(pasted).ownText, names: [] });
}

// Saves one. False before the table exists.
export async function addVoiceExample(kind: VoiceKind, body: string): Promise<boolean> {
  if (!isClientsStoreConfigured()) return false;
  const { error } = await db().from(TABLE).insert({ kind, body });
  if (missingTable(error, /\bvoice_examples\b/)) return false;
  if (error) throw error;
  return true;
}

// Takes one out for good: an added one is deleted, and a sent one stays on
// its thread but is never learned from again. False when it isn't there, null
// before the table or the column exists.
export async function removeVoiceExample(source: VoiceRow["source"], id: string): Promise<boolean | null> {
  if (source === "sent") return skipForVoice(id);
  if (!isClientsStoreConfigured() || !isRecordId(id)) return false;
  const { data, error } = await db().from(TABLE).delete().eq("id", id).select("id").maybeSingle();
  if (missingTable(error, /\bvoice_examples\b/)) return null;
  if (error) throw error;
  return !!data;
}

export type Kept = { percent: number; drafts: number };

// How much of his latest drafts he kept, by kind, to the nearest 5%.
export async function keptByKind(): Promise<Partial<Record<VoiceKind, Kept>>> {
  const shares = new Map<VoiceKind, number[]>();
  for (const { template, keptShare } of await listKeptShares()) {
    const kind = voiceKindOf(template);
    if (!kind) continue;
    const list = shares.get(kind) ?? [];
    if (list.length < KEPT_OVER) shares.set(kind, [...list, keptShare]);
  }
  return Object.fromEntries(
    [...shares].map(([kind, list]) => [
      kind,
      { drafts: list.length, percent: Math.round(list.reduce((a, b) => a + b, 0) / list.length / 5) * 5 },
    ]),
  );
}
