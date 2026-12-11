import {
  EMPTY_PARAGRAPH_SENTINEL,
  inlineContentToMdast,
  isParagraph,
  isSentinelParagraph,
  type MdastHeading,
  type MdastParagraph,
  parseInlineChildren,
  stringifyBlock,
} from "../../helpers.js";
import type { BlockCodec } from "../../types.js";
import { markQuoteLead } from "../export-text.js";
import { markListLead } from "../minimal-text.js";

export const paragraphCodec: BlockCodec<MdastParagraph | MdastHeading> = {
  name: "paragraph",

  serialize(node, ctx) {
    if (node.attrs.level !== null) {
      return stringifyBlock(ctx, {
        type: "heading",
        depth: Number(node.attrs.level),
        children: inlineContentToMdast(node, ctx),
      });
    }
    const paragraph: MdastParagraph = {
      type: "paragraph",
      children: inlineContentToMdast(node, ctx),
    };
    if (isSentinelParagraph(paragraph))
      paragraph.children = [{ type: "text", value: EMPTY_PARAGRAPH_SENTINEL }];
    if (ctx.leadsQuote) markQuoteLead(paragraph.children[0]);
    if (
      typeof node.attrs.path === "string" &&
      node.attrs.path.length > 0 &&
      !node.attrs.path.endsWith(">")
    ) {
      markListLead(paragraph);
    }
    return stringifyBlock(ctx, paragraph);
  },

  parse(ast, ctx) {
    if (ast.type === "heading") {
      return ctx.schema.node(
        "paragraph",
        { level: ast.depth },
        parseInlineChildren(ast.children, ctx),
      );
    }
    if (!isParagraph(ast)) return null;
    if (isSentinelParagraph(ast)) return ctx.schema.node("paragraph");
    return ctx.schema.node("paragraph", null, parseInlineChildren(ast.children, ctx));
  },
};
