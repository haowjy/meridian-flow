import type { MarkCodec } from "../../types.js";

export const emMarkCodec: MarkCodec<{ type: string }> = {
  name: "em",

  serialize(children) {
    return [{ type: "emphasis", children }];
  },

  parse(ast) {
    return ast.type === "emphasis" ? {} : null;
  },
};
