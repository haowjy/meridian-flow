import { composerSkillNodeSpec } from "@meridian/prosemirror-schema";
import { mergeAttributes, Node } from "@tiptap/core";
import { type NodeViewProps, NodeViewWrapper } from "@tiptap/react";
import {
  type ComposerSkillAttrs,
  parseClipboardSkill,
} from "@/client/chat-submissions/composer-document";
import { SkillToken } from "@/rich-content/SkillToken";

export const ComposerSkillNode = Node.create({
  name: "composerSkill",
  group: composerSkillNodeSpec.group,
  inline: composerSkillNodeSpec.inline,
  atom: composerSkillNodeSpec.atom,
  selectable: composerSkillNodeSpec.selectable,
  draggable: composerSkillNodeSpec.draggable,
  addAttributes: () =>
    Object.fromEntries(
      Object.entries(composerSkillNodeSpec.attrs).map(([key, attr]) => [
        key,
        { default: attr.default, rendered: false },
      ]),
    ),
  parseHTML: () => [
    {
      tag: "span[data-composer-skill]",
      getAttrs: (element) =>
        parseClipboardSkill(
          element instanceof HTMLElement ? element.getAttribute("data-composer-skill") : null,
        ) ?? false,
    },
  ],
  renderText: ({ node }) => `/${(node.attrs as ComposerSkillAttrs).slug}`,
  renderHTML: ({ node, HTMLAttributes }) => {
    const value = node.attrs as ComposerSkillAttrs;
    return [
      "span",
      mergeAttributes(HTMLAttributes, {
        "data-composer-skill": JSON.stringify({
          slug: value.slug,
          name: value.name,
          description: value.description,
        }),
      }),
      `/${value.slug}`,
    ];
  },
});

export function ComposerSkillAtom({ node }: NodeViewProps) {
  const skill = node.attrs as ComposerSkillAttrs;
  return (
    <NodeViewWrapper as="span" className="inline-block align-baseline" contentEditable={false}>
      <SkillToken slug={skill.slug} name={skill.name} description={skill.description} />
    </NodeViewWrapper>
  );
}
