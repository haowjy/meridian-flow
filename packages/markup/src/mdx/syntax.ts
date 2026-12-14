import type { Extension } from "mdast-util-from-markdown";
import remarkMdx from "remark-mdx";
import type { Processor } from "unified";
import {
  type Construct,
  type MicromarkExtension,
  openHtmlCommentCheck,
  type Tokenizer,
} from "../markdown/comment-syntax.js";
import { VOID_ELEMENTS } from "../markdown/html-tag.js";

function guardJsxFromHtmlComments(construct: Construct): Construct {
  const original = construct.tokenize;
  const tokenize: Tokenizer = function (effects, ok, nok) {
    const start = original.call(this, effects, ok, nok);
    return (code) => effects.check(openHtmlCommentCheck, nok, start)(code);
  };
  return { ...construct, tokenize };
}

export function remarkMdxWithHtmlVoidElements(this: Processor): void {
  remarkMdx.call(this);
  const data = this.data() as {
    micromarkExtensions?: MicromarkExtension[];
    fromMarkdownExtensions?: (Extension | Extension[])[];
  };
  for (const ext of data.micromarkExtensions ?? []) {
    for (const section of [ext.flow, ext.text]) {
      const entry = section?.[60];
      if (!entry) continue;
      if (Array.isArray(entry)) {
        section[60] = entry.map((item) =>
          item.name?.startsWith("mdxJsx") ? guardJsxFromHtmlComments(item) : item,
        );
      } else if (entry.name?.startsWith("mdxJsx")) {
        section[60] = guardJsxFromHtmlComments(entry);
      }
    }
  }
  const extend = (extension: Extension | Extension[]): void => {
    if (Array.isArray(extension)) {
      extension.forEach(extend);
      return;
    }
    const exits = extension.exit;
    if (!exits) return;
    for (const token of ["mdxJsxFlowTag", "mdxJsxTextTag"] as const) {
      const exit = exits[token];
      if (!exit) continue;
      exits[token] = function (token) {
        // remark-mdx has already validated and decoded the tag. Only HTML's
        // lowercase void names close implicitly; component names remain JSX.
        // The tag is established by remark-mdx’s matching enter handler.
        const tag = this.data.mdxJsxTag as NonNullable<typeof this.data.mdxJsxTag>;
        if (!tag.close && tag.name && VOID_ELEMENTS.has(tag.name)) tag.selfClosing = true;
        exit.call(this, token);
      };
    }
  };
  data.fromMarkdownExtensions?.forEach(extend);
}
