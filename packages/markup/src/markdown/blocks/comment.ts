import type { BlockCodec } from "../../types.js";
import { commentSyntax, formatComment, type MdastCommentBlock } from "../comment-syntax.js";

export const commentBlockCodec: BlockCodec<MdastCommentBlock> = {
  name: "comment_block",

  serialize(node) {
    return formatComment(node.textContent, commentSyntax(node.attrs.syntax), true);
  },

  parse(ast, ctx) {
    if (ast.type !== "commentBlock" || !ctx.schema.nodes.comment_block) return null;
    const value = typeof ast.value === "string" ? ast.value : "";
    return ctx.schema.node(
      "comment_block",
      { syntax: commentSyntax(ast.syntax) },
      value.length > 0 ? [ctx.schema.text(value)] : [],
    );
  },
};
