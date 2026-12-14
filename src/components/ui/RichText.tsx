// Writing drawn from its tree (src/lib/rich-text.ts) as React elements,
// never as raw HTML: paragraphs, line breaks, bold, italics, underline,
// strike-through, lists, quotes and links, inside a div. A link opens in a
// new tab, and one that isn't the site's own (one `words` doesn't name)
// shows its host, address or number after its words, muted, unless the
// words already say it, so a link can't pass as something it isn't,
// whoever wrote it. An href the link rule refuses draws as its words alone.
// `wordsOnly` draws every link as its words, unlinked, with nothing beside
// it (the writing field's box before its editor mounts). Words loose beside
// blocks are a paragraph of their own. Server and client safe.

import { Fragment, type ReactNode } from "react";
import {
  asBlocks,
  isSafeHref,
  shownBeside,
  siteWordsOf,
  wordsOf,
  type RichNode,
  type SiteWords,
} from "@/lib/rich-text";

type Drawing = { site: (href: string) => string | undefined; wordsOnly: boolean };

const each = (list: readonly RichNode[], how: Drawing): ReactNode[] => list.map((node, i) => draw(node, i, how));

function draw(node: RichNode, key: number, how: Drawing): ReactNode {
  switch (node.type) {
    case "text":
      return <Fragment key={key}>{node.text}</Fragment>;
    case "br":
      return <br key={key} />;
    case "strong":
    case "em":
    case "u":
    case "s": {
      const Mark = node.type;
      return <Mark key={key}>{each(node.children, how)}</Mark>;
    }
    case "a": {
      const linkWords = each(node.children, how);
      if (how.wordsOnly || !isSafeHref(node.href)) return <Fragment key={key}>{linkWords}</Fragment>;
      const beside = how.site(node.href) === undefined ? shownBeside(node.href, wordsOf(node.children)) : undefined;
      return (
        <Fragment key={key}>
          <a
            href={node.href}
            target="_blank"
            rel="noopener noreferrer nofollow"
            className="underline underline-offset-4 hover:text-accent"
          >
            {linkWords}
          </a>
          {beside ? <span className="text-muted">{` (${beside})`}</span> : null}
        </Fragment>
      );
    }
    case "p":
      return <p key={key}>{each(node.children, how)}</p>;
    case "ul":
      return (
        <ul key={key} className="list-disc space-y-1 pl-5">
          {each(node.children, how)}
        </ul>
      );
    case "ol":
      return (
        <ol key={key} className="list-decimal space-y-1 pl-5">
          {each(node.children, how)}
        </ol>
      );
    case "li":
      return <li key={key}>{each(node.children, how)}</li>;
    case "blockquote":
      return (
        <blockquote key={key} className="space-y-3 border-l-2 border-border pl-3 text-muted">
          {each(asBlocks(node.children), how)}
        </blockquote>
      );
  }
}

export default function RichText({
  nodes,
  words,
  wordsOnly = false,
  className = "",
}: {
  nodes: readonly RichNode[];
  // A site link's words for this project (siteLinkWords in
  // src/lib/project-links.ts), as a callback or, from a server component to
  // a client one, a map from address to words.
  words?: SiteWords;
  wordsOnly?: boolean;
  className?: string;
}) {
  const how: Drawing = { site: siteWordsOf(words), wordsOnly };
  return <div className={`space-y-3 break-words ${className}`.trim()}>{each(asBlocks(nodes), how)}</div>;
}
