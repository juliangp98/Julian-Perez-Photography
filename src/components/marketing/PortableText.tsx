// Brand-styled Portable Text renderer. Sanity returns body content as
// Portable Text (an array of blocks — paragraphs, headings, images, etc.),
// and @portabletext/react's <PortableText> walks the tree invoking these
// serializers. Without custom serializers the output is minimally-styled
// HTML.
//
// Three groups of overrides:
//  - `types.image`  → render inline images via SafeImage (next/image +
//    onError fallback) with LQIP blur
//  - `block.h2/h3/blockquote` → brand typography (serif headings, accent rule)
//  - `marks.link`  → external safety (noreferrer) + same-tab for internal
//
// Kept a plain component (no "use client") so it can be composed into the
// journal detail page which is a server component. The image serializer
// renders as a client island via SafeImage; Next still handles the image
// optimization server-side regardless.
//
// The same component can render About-page body content if that ever moves
// to Portable Text — no changes expected.

import Link from "next/link";
import {
  PortableText as BasePortableText,
  type PortableTextComponents,
  type PortableTextListItemComponent,
  type PortableTextMarkComponentProps,
  type PortableTextTypeComponentProps,
} from "@portabletext/react";
import SafeImage from "@/components/ui/SafeImage";
import { croppedSize } from "@/lib/photo-crop";
import { urlFor } from "@/sanity/image";
import type { SanityImageAsset } from "@/sanity/types";

// Sanity stores inline images as a block of `_type: "image"` and the
// GROQ query projects them with `asset->{ url, metadata { lqip, dimensions } }`.
// Type narrows what the serializer receives.
type InlineImageValue = SanityImageAsset & { _type: "image"; caption?: string };

function InlineImage({ value }: PortableTextTypeComponentProps<InlineImageValue>) {
  const asset = value.asset;
  if (!asset?.url) return null;
  // The shape Studio's crop leaves, so the page doesn't move as the photo comes
  // in. A square if Sanity ever returns one without its size (rare but possible
  // for legacy assets).
  const { width, height } = croppedSize(asset.metadata?.dimensions ?? { width: 1600, height: 1600 }, value.crop);
  const src = urlFor(value).width(1600).fit("max").auto("format").url();
  // Its description (alt) is for a screen reader and never shown.
  const caption = value.caption?.trim();
  return (
    <figure className="my-8 sm:my-10">
      <SafeImage
        src={src}
        alt={value.alt ?? ""}
        width={width}
        height={height}
        sizes="(min-width: 728px) 680px, 100vw"
        placeholder={asset.metadata?.lqip ? "blur" : "empty"}
        blurDataURL={asset.metadata?.lqip}
        className="w-full h-auto rounded-md"
      />
      {caption && <figcaption className="mt-3 text-[15px] text-muted">{caption}</figcaption>}
    </figure>
  );
}

function ExternalLink({
  value,
  children,
}: PortableTextMarkComponentProps<{ _type: "link"; href?: string }>) {
  const href = value?.href ?? "#";
  const isExternal = /^https?:\/\//i.test(href);
  if (isExternal) {
    return (
      <a
        href={href}
        target="_blank"
        rel="noreferrer noopener"
        className="underline underline-offset-4 hover:text-accent transition"
      >
        {children}
      </a>
    );
  }
  // Internal links go through next/link for client-side nav.
  return (
    <Link
      href={href}
      className="underline underline-offset-4 hover:text-accent transition"
    >
      {children}
    </Link>
  );
}

// A list that starts indented comes with an item around it that holds nothing
// but the inner list. That item shows no marker, or the page would have a
// bullet beside an empty line.
const ListItem: PortableTextListItemComponent = ({ children, value }) => {
  const held = value?.children ?? [];
  const onlyAList = held.length === 1 && (held[0]._type as string) === "@list";
  return <li className={onlyAList ? "list-none" : undefined}>{children}</li>;
};

const components: PortableTextComponents = {
  types: {
    image: InlineImage,
  },
  block: {
    // Body copy (h1 reserved for page title — never render h1 inside post body).
    h2: ({ children }) => (
      <h2 className="font-serif text-[28px] leading-tight sm:text-[34px] mt-10 mb-4">{children}</h2>
    ),
    h3: ({ children }) => (
      <h3 className="font-serif text-2xl leading-tight mt-8 mb-3">{children}</h3>
    ),
    blockquote: ({ children }) => (
      <blockquote className="my-8 pl-5 border-l-2 border-accent italic text-muted">
        {children}
      </blockquote>
    ),
    normal: ({ children }) => (
      <p className="my-6">{children}</p>
    ),
  },
  marks: {
    link: ExternalLink,
    strong: ({ children }) => <strong className="font-semibold">{children}</strong>,
    em: ({ children }) => <em className="italic">{children}</em>,
  },
  list: {
    bullet: ({ children }) => (
      <ul className="my-6 pl-6 list-disc space-y-2">{children}</ul>
    ),
    number: ({ children }) => (
      <ol className="my-6 pl-6 list-decimal space-y-2">{children}</ol>
    ),
  },
  listItem: {
    bullet: ListItem,
    number: ListItem,
  },
};

// Using `any` for the value prop because the union of PortableTextBlock +
// SanityImageAsset is painful to express statically and the base component
// handles runtime dispatch via the `_type` discriminator anyway.
// eslint-disable-next-line @typescript-eslint/no-explicit-any
export function PortableText({ value }: { value: any }) {
  return <BasePortableText value={value} components={components} />;
}
