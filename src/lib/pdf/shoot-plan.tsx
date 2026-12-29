// The shoot plan: the PDF Julian prints before a shoot, or hands to a second
// photographer. It draws what src/lib/shoot-plan-pages.ts puts together and
// decides nothing of what's on it. It has no cover: the names, the day and the
// facts he needs first open its first page, under a line that says a surprise is
// one. The sections run on from there, so a short plan is a single sheet.
//
// The file's own title and author say only "Shoot plan", since they show
// where a file is listed.

import { Document, Page, StyleSheet, Text, View } from "@react-pdf/renderer";
import { Fragment } from "react";
import { SHOOT_PLAN, type PlanBlock, type ShootPlan } from "@/lib/shoot-plan-pages";
import {
  BORDER,
  CheckItem,
  fitsAPage,
  FOREGROUND,
  From,
  ListLabel,
  MUTED,
  PageFooter,
  Paragraph,
  Room,
  ROOM,
  ROW_GAP,
  RUNS_ON,
  SectionHeader,
  styles,
} from "./parts";

// The columns, in points: what a line is called, and the timeline's three.
const NAME_WIDTH = 134;
const TIME_WIDTH = 86;
const PLACE_WIDTH = 180;
const WHAT_WIDTH = 250;

// A heading with the space around it.
const HEADING_HEIGHT = 36;

const s = StyleSheet.create({
  surprise: {
    borderWidth: 1.5,
    borderColor: FOREGROUND,
    padding: 10,
    marginBottom: 18,
  },
  strong: { fontWeight: 500 },
  names: {
    fontFamily: "Playfair",
    fontSize: 24,
    lineHeight: 1.25,
    marginBottom: 4,
  },
  timeRow: {
    flexDirection: "row",
    borderBottomWidth: 0.5,
    borderBottomColor: BORDER,
    paddingVertical: 5,
  },
  bullet: { flexDirection: "row", marginBottom: 4 },
});

// An answer beside what it's called. One with no name of its own goes on from
// the one above it.
function Line({ label, text, from }: { label: string; text: string; from?: string }) {
  return (
    <>
      {label ? <Room points={ROOM.answer} /> : null}
      <View style={styles.row}>
        <Text style={[styles.label, { width: NAME_WIDTH, flexShrink: 0, paddingRight: 10 }]}>{label}</Text>
        <Text style={[styles.value, { flex: 1, paddingBottom: ROW_GAP }]} {...RUNS_ON}>
          {text}
          <From>{from}</From>
        </Text>
      </View>
    </>
  );
}

function Block({ block }: { block: PlanBlock }) {
  switch (block.kind) {
    case "line":
      return <Line label={block.label} text={block.said.text} from={block.said.from} />;
    case "answer":
      return <Paragraph label={block.question} value={block.said.text} />;
    case "time":
      return (
        <View style={s.timeRow} wrap={!fitsAPage(block.time, TIME_WIDTH)}>
          <Text style={[styles.value, s.strong, { width: TIME_WIDTH, paddingRight: 10 }]}>{block.time}</Text>
          <Text style={[styles.value, { width: WHAT_WIDTH, paddingRight: 10 }]}>{block.what}</Text>
          <Text style={[styles.value, { width: PLACE_WIDTH, color: MUTED }]}>{block.place}</Text>
        </View>
      );
    case "ticks":
      return (
        <>
          <ListLabel>{block.name}</ListLabel>
          {block.items.map((item, i) => (
            <CheckItem key={i} label={item.text} from={item.from} gap={i === block.items.length - 1 ? 14 : 4} />
          ))}
        </>
      );
    case "heading":
      return (
        <>
          <Room points={ROOM.label + HEADING_HEIGHT} />
          <Text style={[styles.value, s.strong, { marginTop: 8, marginBottom: 6 }]}>{block.text}</Text>
        </>
      );
    case "bullets":
      return (
        <>
          <ListLabel>{block.heading}</ListLabel>
          {block.items.map((item, i) => (
            <View key={i} style={[s.bullet, { marginBottom: i === block.items.length - 1 ? 14 : 4 }]}>
              <Text style={[styles.value, { width: 14 }]}>•</Text>
              <Text style={[styles.value, { flex: 1 }]} {...RUNS_ON}>
                {item}
              </Text>
            </View>
          ))}
        </>
      );
  }
}

// The timeline's rows are a table, so what's under them stands a little apart.
function Blocks({ blocks }: { blocks: readonly PlanBlock[] }) {
  return blocks.map((block, i) => (
    <Fragment key={i}>
      {block.kind !== "time" && blocks[i - 1]?.kind === "time" ? <View style={{ height: 12 }} /> : null}
      <Block block={block} />
    </Fragment>
  ));
}

export function ShootPlanPdf({ plan }: { plan: ShootPlan }) {
  return (
    <Document title={SHOOT_PLAN} author={SHOOT_PLAN}>
      <Page size="LETTER" style={styles.page}>
        {plan.surprise ? (
          <View style={s.surprise} wrap={false}>
            <Text style={[styles.value, s.strong]}>{plan.surprise}</Text>
          </View>
        ) : null}
        <Text style={s.names}>{plan.names}</Text>
        <Text style={[styles.value, { color: MUTED, marginBottom: 14 }]}>{plan.under}</Text>
        <Blocks blocks={plan.glance} />
        {plan.headline ? <Text style={[styles.value, s.strong, { marginTop: 8 }]}>{plan.headline}</Text> : null}
        {plan.nothing ? <Text style={[styles.value, { marginTop: 14 }]}>{plan.nothing}</Text> : null}
        {plan.sections.map((section) => (
          <Fragment key={section.id}>
            <SectionHeader title={section.title} over={section.blocks[0]?.kind === "heading" ? HEADING_HEIGHT : 0} />
            <Blocks blocks={section.blocks} />
          </Fragment>
        ))}
        <PageFooter part={plan.foot} />
      </Page>
      {/* What takes a page of its own goes here, after the words. */}
    </Document>
  );
}
