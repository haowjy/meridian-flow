import type { MarkCodec } from "../../types.js";

export const codeMarkCodec: MarkCodec<{ type: string }> = {
  name: "code",

  serialize(children) {
    const value = children
      .map((child) => {
        if (child.type === "break") return "\n";
        if (child.type === "image" && "alt" in child) return child.alt ?? "";
        return "value" in child && typeof child.value === "string" ? child.value : "";
      })
      .join("");
    return [{ type: "inlineCode", value }];
  },

  parse(ast) {
    return ast.type === "inlineCode" ? {} : null;
  },
};
