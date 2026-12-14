import type { BlockCodec } from "../../types.js";
import {
  commentSyntax,
  formatComment,
  type MdastCommentBlock,
  type MdastInlineComment,
} from "../comment-syntax.js";

export const commentBlockCodec: BlockCodec<MdastCommentBlock> = {
  name: "comment_block",

  serialize(node) {
    return formatComment(node.textContent, commentSyntax(node.attrs.syntax), true);
  },

  parse(ast, ctx) {
    if (ast.type !== "commentBlock") return null;
    const value = typeof ast.value === "string" ? ast.value : "";
    return ctx.schema.node(
      "comment_block",
      { syntax: commentSyntax(ast.syntax) },
      value.length > 0 ? [ctx.schema.text(value)] : [],
    );
  },
};

export const inlineCommentCodec: BlockCodec<MdastInlineComment> = {
  name: "inline_comment",

  serialize(node) {
    return formatComment(node.textContent, commentSyntax(node.attrs.syntax), false);
  },

  parse(ast, ctx) {
    if (ast.type !== "inlineComment") return null;
    const value = typeof ast.value === "string" ? ast.value : "";
    return ctx.schema.node(
      "inline_comment",
      { syntax: commentSyntax(ast.syntax) },
      value.length > 0 ? [ctx.schema.text(value)] : [],
    );
  },
};
