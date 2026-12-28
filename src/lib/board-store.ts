// What the hub's projects page is drawn from, read once: every project with its
// booking, and what Today asks for of them. Ask reads the same, so its lines
// agree with the page's. Server-only.

import "server-only";
import * as Sentry from "@sentry/nextjs";
import type { BoardRecord } from "./board";
import { attachBookings } from "./bookings-store";
import { listClients } from "./clients";
import { getServices } from "./content";
import { studioToday } from "./field-format";
import type { TodayRow } from "./today";
import { todayListFor } from "./today-list";

export type Board = {
  // Newest activity first (listClients).
  records: BoardRecord[];
  // What needs the owner now, from every project.
  todays: TodayRow[];
  today: string;
  catalog: Awaited<ReturnType<typeof getServices>>;
  // The bookings couldn't be read: no project says which it's in, and each reads
  // its own last contact.
  bookingsUnread: boolean;
};

export async function readBoard(route: string): Promise<Board> {
  const [clients, catalog] = await Promise.all([listClients(), getServices()]);
  // One day for the bookings' last contact, Today's rows and the lists.
  const today = studioToday();
  let records: BoardRecord[] = clients;
  let bookingsUnread = false;
  try {
    records = await attachBookings(clients, route, { today });
  } catch (err) {
    Sentry.captureException(err, { tags: { route, stage: "bookings" }, level: "warning" });
    bookingsUnread = true;
  }
  return { records, todays: todayListFor(records, catalog, today), today, catalog, bookingsUnread };
}
