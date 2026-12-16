import { type Frontmatter, serializeFrontmatter } from "../../frontmatter.js";
import type { BlockCodec } from "../../types.js";

export const frontmatterCodec: BlockCodec<Frontmatter> = {
  name: "frontmatter",

  serialize(node) {
    return serializeFrontmatter(node.textContent);
  },

  parse(finding, { schema }) {
    if (finding.kind !== "frontmatter") return null;
    const yaml = finding.text.replace(/\r?\n$/, "");
    return schema.node("frontmatter", null, yaml ? schema.text(yaml) : undefined);
  },
};
