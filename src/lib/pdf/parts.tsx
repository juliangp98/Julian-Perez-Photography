// What the plan PDFs share: the fonts, the colors, the styles of a page, its
// cover and its foot, a couple's "What you told me", a section, a labelled line
// and a tick box, what may run on to another page, and how an answer is read. Importing this registers the
// fonts, so it stays with the documents, out of anything the browser or a page
// loads (render.tsx loads a document on first use). A plan's own pieces (a
// table, a note) stay in its document.
//
// The plans are read on paper, so their sizes are print sizes, in points: 11
// for what's read, 10 for a label, 9 at the foot of a page and nothing under.

import { Font, Page, Path, Rect, StyleSheet, Svg, View } from "@react-pdf/renderer";
import { Children, isValidElement, type ReactNode } from "react";
import { READING_FONT, fontFile } from "./letters";
import { Text } from "./text";

// Variable TTFs, bundled in public/fonts/.
const [title, reading] = [fontFile("PlayfairDisplay-Variable.ttf"), fontFile(READING_FONT)];

Font.register({
  family: "Playfair",
  fonts: [
    { src: title, fontWeight: 400 },
    { src: title, fontWeight: 700 },
  ],
});

Font.register({
  family: "Inter",
  fonts: [
    { src: reading, fontWeight: 400 },
    { src: reading, fontWeight: 500 },
  ],
});

// A title's font, with the reading one for the letters it lacks (Greek).
export const TITLE_FONT = ["Playfair", "Inter"];

export const ACCENT = "#8a6e4b";
export const FOREGROUND = "#0e0e0e";
export const MUTED = "#6b6b6b";
export const BORDER = "#e7e4dd";

const READING = 11;
const LABEL = 10;
// How tall a line of either is, so a label stands level with its answer.
const LINE = READING * 1.5;
// The room a page has between its margins: how wide, and how many lines, less
// one for the space around a row.
const PAGE_WIDTH = 516;
const PAGE_LINES = Math.floor(696 / LINE) - 1;
// A label's column.
const LABEL_WIDTH = 170;
// A tick box with the space beside it.
const TICK_WIDTH = 19;

export const styles = StyleSheet.create({
  page: {
    fontFamily: "Inter",
    fontSize: READING,
    color: FOREGROUND,
    paddingTop: 48,
    paddingBottom: 48,
    paddingHorizontal: 48,
  },
  // Cover
  coverPage: {
    fontFamily: "Inter",
    color: FOREGROUND,
    paddingHorizontal: 48,
    paddingVertical: 48,
    display: "flex",
    flexDirection: "column",
    justifyContent: "center",
  },
  coverBrand: {
    fontFamily: TITLE_FONT,
    fontSize: 18,
    color: FOREGROUND,
    marginBottom: 4,
  },
  coverRule: {
    width: 60,
    height: 2,
    backgroundColor: ACCENT,
    marginBottom: 48,
  },
  coverTitle: {
    fontFamily: TITLE_FONT,
    fontSize: 32,
    color: FOREGROUND,
    marginBottom: 16,
  },
  coverMeta: {
    fontSize: 12,
    color: MUTED,
    marginBottom: 6,
    lineHeight: 1.5,
  },
  // Section headers
  sectionHeader: {
    fontFamily: TITLE_FONT,
    fontSize: 18,
    color: FOREGROUND,
    marginBottom: 4,
  },
  sectionRule: {
    height: 1.5,
    backgroundColor: ACCENT,
    marginBottom: 16,
    width: 40,
  },
  // A label and its answer
  row: {
    flexDirection: "row",
  },
  label: {
    fontSize: LABEL,
    lineHeight: LINE / LABEL,
    color: MUTED,
  },
  value: {
    fontSize: READING,
    lineHeight: LINE / READING,
    color: FOREGROUND,
  },
  // A tick box and its line
  checkItem: {
    paddingLeft: TICK_WIDTH,
  },
  checkbox: {
    position: "absolute",
    top: (LINE - 10) / 2,
    left: 0,
    width: 10,
    height: 10,
  },
  // Footer
  footer: {
    position: "absolute",
    bottom: 24,
    left: 48,
    right: 48,
    flexDirection: "row",
    justifyContent: "space-between",
  },
  footerText: {
    fontSize: 9,
    color: MUTED,
  },
});

export type Answers = Record<string, string | string[] | undefined>;

// One answer as text, a multi-select's picks with commas between; "" when it
// wasn't answered.
export function a(answers: Answers, key: string): string {
  const v = answers[key];
  if (v === undefined || v === null) return "";
  return Array.isArray(v) ? v.join(", ") : String(v);
}

// A multi-select's picks; none for an answer that isn't one.
export function aList(answers: Answers, key: string): string[] {
  const v = answers[key];
  if (!v) return [];
  return Array.isArray(v) ? v : [];
}

// The couple as a plan names them. A name nobody filled in leaves no stray
// "&" behind.
export function coupleNames(answers: Answers): string {
  return [a(answers, "fullName"), a(answers, "partnerFullName")].filter(Boolean).join(" & ");
}

// ── What runs on to another page ──
//
// An answer runs on, however long it is: one kept whole and taller than a page
// would be cut off at its foot. A row or a tick box is kept whole, and a title
// or a label moves to the next page when what it names wouldn't start under
// it. The library works that out for what stands straight on the page, so
// these pieces are drawn there and never inside a box of their own.

// The room a piece needs under it to start on this page: with less, it and
// what follows start the next one.
export function Room({ points }: { points: number }) {
  return <View minPresenceAhead={points} />;
}
// Two lines of an answer; the same under a label, with the space around both;
// and a section's title above that.
const ANSWER_ROOM = LINE * 2;
const LABEL_ROOM = LINE + ANSWER_ROOM + 22;
// The space under a row: its answer's own, for the reason RUNS_ON gives, and
// part of the room the row asks for.
export const ROW_GAP = 6;
export const ROOM = { answer: ANSWER_ROOM + ROW_GAP + 1, label: LABEL_ROOM, title: LABEL_ROOM + 72 };

// How an answer splits over two pages: at least a line under or beside its
// label, and never a single one on the next page. The space after it is its
// own padding: the library moves a text whole when only its margin is past the
// foot, away from its label.
export const RUNS_ON = { orphans: 1, widows: 2 };

// Whether a row's text fits on a page in a column this wide, counting every
// letter as the widest there is. One that might not is let run on.
export function fitsAPage(text: string, width: number): boolean {
  const lines = text.split("\n").map((line) => Math.ceil((line.length * READING) / width) || 1);
  return lines.reduce((sum, n) => sum + n, 0) <= PAGE_LINES;
}

// ── The pieces ──

// A plan's first page: whose it is, what it is, then the couple, the date and
// the place, a line each, and a note when the plan has one.
export function Cover({ title, lines, note }: { title: string; lines: string[]; note?: string }) {
  return (
    <>
      <Text style={styles.coverBrand}>Julian Perez Photography</Text>
      <View style={styles.coverRule} />
      <Text style={styles.coverTitle}>{title}</Text>
      {lines.filter(Boolean).map((line, i) => (
        <Text key={i} style={styles.coverMeta}>
          {line}
        </Text>
      ))}
      {note ? <Text style={[styles.value, { color: MUTED, marginTop: 32 }]}>{note}</Text> : null}
    </>
  );
}

// `over` is the height of a heading that stands between the title and what it's
// over, which has to come along to the next page with it.
export function SectionHeader({ title, over = 0 }: { title: string; over?: number }) {
  return (
    <>
      <Room points={ROOM.title + over} />
      <View style={{ marginTop: 24 }} wrap={false}>
        <Text style={styles.sectionHeader}>{title}</Text>
        <View style={styles.sectionRule} />
      </View>
    </>
  );
}

// A section under others on its page. With no answer to any of its questions
// it isn't drawn, so its title never stands with nothing under it.
export function Section({ title, children }: { title: string; children: ReactNode }) {
  const answered = Children.toArray(children).some(
    (child) => !isValidElement<{ value?: string }>(child) || child.props.value !== "",
  );
  if (!answered) return null;
  return (
    <>
      <SectionHeader title={title} />
      {children}
    </>
  );
}

// A short answer, beside its label.
export function Field({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <>
      <Room points={ROOM.answer} />
      <View style={styles.row}>
        <Text style={[styles.label, { width: LABEL_WIDTH, flexShrink: 0, paddingRight: 10 }]}>{label}</Text>
        <Text style={[styles.value, { flex: 1, paddingBottom: ROW_GAP }]} {...RUNS_ON}>
          {value}
        </Text>
      </View>
    </>
  );
}

// An answer with room to run on, under its label or its whole question.
export function Paragraph({ label, value }: { label: string; value: ReactNode }) {
  if (!value) return null;
  return (
    <>
      <Room points={ROOM.label} />
      <Text style={[styles.label, { marginTop: 4 }]}>{label}</Text>
      <Text style={[styles.value, { paddingBottom: 14 }]} {...RUNS_ON}>
        {value}
      </Text>
    </>
  );
}

// The name of a list, over it.
export function ListLabel({ children }: { children: string }) {
  return (
    <>
      <Room points={ROOM.label} />
      <Text style={[styles.label, { marginBottom: 6 }]}>{children}</Text>
    </>
  );
}

// The first page after a couple's cover: what they said they want, which the
// rest of their plan then leaves out. Every line of it is their own answer. A
// plan gives the lines each part holds, and with none answered there's no page.
type Told = [label: string, value: string][];
export function WhatYouToldMe({ feel, matters }: { feel: Told; matters: Told }) {
  const parts = ([["The feel", feel], ["What matters most", matters]] as const).filter(([, lines]) => lines.some(([, value]) => value));
  if (!parts.length) return null;
  return (
    <Page size="LETTER" style={styles.page}>
      <SectionHeader title={TOLD} />
      {parts.map(([title, lines]) => (
        <Section key={title} title={title}>
          {lines.map(([label, value]) => (
            <Field key={label} label={label} value={value} />
          ))}
        </Section>
      ))}
      <PageFooter part={TOLD} />
    </Page>
  );
}
const TOLD = "What you told me";

// One line with its box, ticked when it was picked and empty when it's Julian's
// to tick on the day. The box is dark, so it prints. `gap` is the space under
// it, and `from` where the line came from, when that's worth saying.
type Check = { label: string; checked?: boolean; gap?: number; from?: string };
export function CheckItem({ label, checked = false, gap = 4, from }: Check) {
  return (
    <View style={[styles.checkItem, { marginBottom: gap }]} wrap={!fitsAPage(`${label} ${from ?? ""}`, PAGE_WIDTH - TICK_WIDTH)}>
      <Svg style={styles.checkbox} viewBox="0 0 10 10">
        <Rect x={0.5} y={0.5} width={9} height={9} stroke={FOREGROUND} strokeWidth={1} fill="none" />
        {checked ? <Path d="M2.4 5.2 L4.3 7.1 L7.7 3.1" stroke={FOREGROUND} strokeWidth={1.3} fill="none" /> : null}
      </Svg>
      <Text style={styles.value}>
        {label}
        <From>{from}</From>
      </Text>
    </View>
  );
}

// Where words came from, small and after them, all on one line: "on the call,
// Oct 3".
export function From({ children }: { children?: string }) {
  return children ? <Text style={{ fontSize: LABEL, color: MUTED }}>{` ${children.replaceAll(" ", "\u00a0")}`}</Text> : null;
}

// The foot of every page but the cover: the part of the plan it's in, and
// which page of how many it is.
export function PageFooter({ part }: { part: string }) {
  return (
    <View style={styles.footer} fixed>
      <Text style={styles.footerText}>{part}</Text>
      <Text style={styles.footerText} render={({ pageNumber, totalPages }) => `Page ${pageNumber} of ${totalPages}`} />
    </View>
  );
}
