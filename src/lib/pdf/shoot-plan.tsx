// The shoot plan: the PDF Julian prints before a shoot, or hands to a second
// photographer. It draws what src/lib/shoot-plan-pages.ts puts together and
// decides nothing of what's on it. It has no cover: the names, the day and the
// facts he needs first open its first page, under a line that says a surprise is
// one. The sections run on from there, so a short plan is a single sheet.
//
// After the words comes a full page for each map, timeline and general file, then
// small pictures six to a page, all with the same foot and page numbers. Another
// PDF's page is an empty frame here, filled in once the plan is drawn.
//
// The file's own title and author say only "Shoot plan", since they show
// where a file is listed.

import { Document, Image, Page, StyleSheet, View } from "@react-pdf/renderer";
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
  TITLE_FONT,
} from "./parts";
import type { PictureGroup, Sheet } from "./plan-files";
import { FRAMES, picturePages } from "./sheets";
import { Link, Text } from "./text";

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
    fontFamily: TITLE_FONT,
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
  // A full page's words, over its frame, on one line each.
  sheetHead: { position: "absolute", top: 36, left: 48, right: 48 },
  sheetTitle: {
    fontFamily: TITLE_FONT,
    fontSize: 18,
    color: FOREGROUND,
    maxLines: 1,
    textOverflow: "ellipsis",
  },
  sheetUnder: { fontSize: 10, lineHeight: 1.4, color: MUTED, maxLines: 1, textOverflow: "ellipsis" },
  pictures: { flexDirection: "row", flexWrap: "wrap", justifyContent: "space-between" },
  picture: { width: 250, marginBottom: 12 },
});

// A small picture's place, in points.
const PICTURE_HEIGHT = 186;

// An answer beside what it's called. One with no name of its own goes on from
// the one above it.
function Line({ label, text, from, href }: { label: string; text: string; from?: string; href?: string }) {
  return (
    <>
      {label ? <Room points={ROOM.answer} /> : null}
      <View style={styles.row}>
        <Text style={[styles.label, { width: NAME_WIDTH, flexShrink: 0, paddingRight: 10 }]}>{label}</Text>
        <Text style={[styles.value, { flex: 1, paddingBottom: ROW_GAP }]} {...RUNS_ON}>
          {href ? (
            <Link src={href} style={{ color: FOREGROUND }}>
              {text}
            </Link>
          ) : (
            text
          )}
          <From>{from}</From>
        </Text>
      </View>
    </>
  );
}

// A full page: its name, who sent it and when, and its map as large as the page
// allows. One from another PDF is left empty.
function SheetPage({ sheet, foot }: { sheet: Sheet; foot: string }) {
  const { page, frame } = FRAMES[sheet.shape];
  return (
    <Page size={page} style={styles.page}>
      <View style={s.sheetHead}>
        <Text style={s.sheetTitle}>{sheet.title}</Text>
        {sheet.under ? <Text style={s.sheetUnder}>{sheet.under}</Text> : null}
        {[sheet.small, sheet.unshown].filter(Boolean).map((line) => (
          <Text key={line} style={s.sheetUnder}>
            {line}
          </Text>
        ))}
      </View>
      <View style={{ position: "absolute", left: frame.x, bottom: frame.y, width: frame.width, height: frame.height }}>
        {sheet.picture ? <Picture jpeg={sheet.picture} /> : null}
      </View>
      <PageFooter part={foot} />
    </Page>
  );
}

// A picture inside its place, whole. The renderer keeps none of it afterwards.
function Picture({ jpeg }: { jpeg: Buffer }) {
  // A PDF's image takes no alternative text here; its name stands beside it.
  // eslint-disable-next-line jsx-a11y/alt-text
  return <Image src={{ data: jpeg, format: "jpg" }} cache={false} style={{ width: "100%", height: "100%", objectFit: "contain" }} />;
}

function PicturesPage({ name, first, pictures, foot }: { name: string; first: number; pictures: PictureGroup["pictures"]; foot: string }) {
  return (
    <Page size="LETTER" style={styles.page}>
      <Text style={s.sheetTitle}>Pictures to go by</Text>
      <Text style={[s.sheetUnder, { marginBottom: 12 }]}>{name}</Text>
      <View style={s.pictures}>
        {pictures.map((picture, i) => (
          <View key={i} style={s.picture} wrap={false}>
            <View style={{ height: PICTURE_HEIGHT }}>
              <Picture jpeg={picture.jpeg} />
            </View>
            <Text style={[s.sheetUnder, { marginTop: 3 }]}>{[first + i, picture.caption].filter(Boolean).join(". ")}</Text>
          </View>
        ))}
      </View>
      <PageFooter part={foot} />
    </Page>
  );
}

function Block({ block }: { block: PlanBlock }) {
  switch (block.kind) {
    case "line":
      return <Line label={block.label} {...block.said} />;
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

export function ShootPlanPdf({
  plan,
  sheets = [],
  pictures = [],
}: {
  plan: ShootPlan;
  sheets?: readonly Sheet[];
  pictures?: readonly PictureGroup[];
}) {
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
        {plan.without ? <Text style={[styles.value, { marginTop: 8 }]}>{plan.without}</Text> : null}
        {plan.nothing ? <Text style={[styles.value, { marginTop: 14 }]}>{plan.nothing}</Text> : null}
        {plan.sections.map((section) => (
          <Fragment key={section.id}>
            <SectionHeader title={section.title} over={section.blocks[0]?.kind === "heading" ? HEADING_HEIGHT : 0} />
            <Blocks blocks={section.blocks} />
          </Fragment>
        ))}
        <PageFooter part={plan.foot} />
      </Page>
      {sheets.map((sheet, i) => (
        <SheetPage key={i} sheet={sheet} foot={plan.foot} />
      ))}
      {picturePages(pictures).map((page, i) => (
        <PicturesPage key={i} {...page} foot={plan.foot} />
      ))}
    </Document>
  );
}
