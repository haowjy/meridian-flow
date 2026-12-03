import type { MarkCodec } from "../../types.js";

export const strikeMarkCodec: MarkCodec<{ type: string }> = {
  name: "strike",

  serialize(children) {
    return [{ type: "delete", children }];
  },

  parse(ast) {
    return ast.type === "delete" ? {} : null;
  },
};
