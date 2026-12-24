// What the plan PDFs share: the fonts, the colors, the styles of a page, its
// cover, a section and a labelled line, and how an answer is read. Importing
// this registers the fonts, so it stays with the documents, out of anything
// the browser or a page loads (render.tsx loads a document on first use). A
// plan's own pieces (a table, a checkbox, a note) stay in its document.

import { Font, StyleSheet, Text, View } from "@react-pdf/renderer";
import path from "path";

// Variable TTFs, bundled in public/fonts/.
const fontsDir = path.join(process.cwd(), "public", "fonts");

Font.register({
  family: "Playfair",
  fonts: [
    { src: path.join(fontsDir, "PlayfairDisplay-Variable.ttf"), fontWeight: 400 },
    { src: path.join(fontsDir, "PlayfairDisplay-Variable.ttf"), fontWeight: 700 },
  ],
});

Font.register({
  family: "Inter",
  fonts: [
    { src: path.join(fontsDir, "Inter-Variable.ttf"), fontWeight: 400 },
    { src: path.join(fontsDir, "Inter-Variable.ttf"), fontWeight: 500 },
  ],
});

export const ACCENT = "#8a6e4b";
export const FOREGROUND = "#0e0e0e";
export const MUTED = "#6b6b6b";

export const styles = StyleSheet.create({
  page: {
    fontFamily: "Inter",
    fontSize: 10,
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
    fontFamily: "Playfair",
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
    fontFamily: "Playfair",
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
    fontFamily: "Playfair",
    fontSize: 16,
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
    marginBottom: 6,
  },
  label: {
    fontSize: 9,
    color: MUTED,
    width: 160,
    flexShrink: 0,
  },
  value: {
    fontSize: 10,
    color: FOREGROUND,
    flex: 1,
    lineHeight: 1.5,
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
    fontSize: 8,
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

export function SectionHeader({ title }: { title: string }) {
  return (
    <View style={{ marginTop: 24 }}>
      <Text style={styles.sectionHeader}>{title}</Text>
      <View style={styles.sectionRule} />
    </View>
  );
}

export function Field({ label, value }: { label: string; value: string }) {
  if (!value) return null;
  return (
    <View style={styles.row}>
      <Text style={styles.label}>{label}</Text>
      <Text style={styles.value}>{value}</Text>
    </View>
  );
}

// The foot of every page but the cover: the studio's name, or the plan's own
// line, and which page it is.
export function PageFooter({ name = "Julian Perez Photography", pageLabel }: { name?: string; pageLabel: string }) {
  return (
    <View style={styles.footer} fixed>
      <Text style={styles.footerText}>{name}</Text>
      <Text style={styles.footerText}>{pageLabel}</Text>
    </View>
  );
}
