import { classifyLinkTarget, isInternalLinkTarget, storedLinkRef } from "@meridian/contracts";
import { type MdastInline, type MdastLink, stringifyBlock } from "../../helpers.js";
import type { BlockCodec, PMNode, SerializeContext } from "../../types.js";

export const referenceCodec: BlockCodec<MdastLink> = {
  name: "reference",

  serialize(node, ctx) {
    return stringifyBlock(ctx, {
      type: "paragraph",
      children: [referenceToMdast(node, ctx)],
    });
  },

  parse(ast, ctx) {
    if (ast.type !== "link") return null;
    const href = ast.url ?? "";
    const target = classifyLinkTarget(href);
    if (!target || !isInternalLinkTarget(target)) return null;
    const children = ast.children ?? [];
    const label = extractPlainLabel(children);
    if (label.length === 0) return null;
    const marks =
      children.length === 1 && children[0]?.type === "inlineCode" && ctx.schema.marks.code
        ? [ctx.schema.marks.code.create()]
        : [];
    return ctx.schema.node(
      "reference",
      {
        href,
        ref: null,
        title: ast.title ?? null,
        label,
      },
      undefined,
      marks,
    );
  },
};

export function referenceToMdast(
  node: PMNode,
  ctx: SerializeContext,
  options?: { inlineCode?: boolean },
): MdastInline {
  const label = String(node.attrs.label ?? "");
  const { href, unwrap } = ctx.links.spellLink({
    href: String(node.attrs.href ?? ""),
    ref: storedLinkRef(node.attrs.ref),
  });
  if (unwrap) return { type: "text", value: label };
  const child: MdastInline | null =
    label.length === 0
      ? null
      : options?.inlineCode
        ? { type: "inlineCode", value: label }
        : { type: "text", value: label };
  return {
    type: "link",
    url: href.replace(/\r/g, "%0D").replace(/\n/g, "%0A"),
    title: node.attrs.title == null ? null : String(node.attrs.title),
    children: child ? [child] : [],
  };
}

function extractPlainLabel(children: readonly MdastInline[]): string {
  let out = "";
  for (const child of children) {
    if ((child.type === "text" || child.type === "inlineCode") && typeof child.value === "string") {
      out += child.value;
    } else if ("children" in child && Array.isArray(child.children)) {
      out += extractPlainLabel(child.children as readonly MdastInline[]);
    }
  }
  return out;
}
