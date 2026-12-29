// The words on a plan. Every document writes them with these and never with the
// library's own, so a character the fonts can't draw never reaches a page
// (./letters.ts).

import { Link as PdfLink, Text as PdfText, type LinkProps, type TextProps } from "@react-pdf/renderer";
import { Children, type PropsWithChildren, type ReactNode } from "react";
import { drawable } from "./letters";

const words = (children: ReactNode): ReactNode => Children.map(children, (child) => (typeof child === "string" ? drawable(child) : child));

export const Text = ({ children, ...rest }: PropsWithChildren<TextProps>) => <PdfText {...rest}>{words(children)}</PdfText>;
export const Link = ({ children, ...rest }: PropsWithChildren<LinkProps>) => <PdfLink {...rest}>{words(children)}</PdfLink>;
