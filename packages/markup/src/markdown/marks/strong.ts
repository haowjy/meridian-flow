import type { MarkCodec } from "../../types.js";

export const strongMarkCodec: MarkCodec<{ type: string }> = {
  name: "strong",

  serialize(children) {
    return [{ type: "strong", children }];
  },

  parse(ast) {
    return ast.type === "strong" ? {} : null;
  },
};
