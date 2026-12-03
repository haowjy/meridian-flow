import type { MarkCodec } from "../../types.js";

export const codeMarkCodec: MarkCodec<{ type: string }> = {
  name: "code",

  serialize(children) {
    const value = children
      .map((child) => {
        if ("children" in child) {
          throw new Error(`Cannot serialize inline code with a nested ${child.type} node`);
        }
        if (child.type === "break") return "\n";
        if (child.type === "image" && "alt" in child) return child.alt ?? "";
        if ("value" in child && typeof child.value === "string") return child.value;
        throw new Error(`Cannot serialize inline code with a ${child.type} node`);
      })
      .join("");
    return [{ type: "inlineCode", value }];
  },

  parse(ast) {
    return ast.type === "inlineCode" ? {} : null;
  },
};
