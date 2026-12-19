// @vitest-environment jsdom
import { Editor } from "@tiptap/core";
import { Slice } from "@tiptap/pm/model";
import { afterEach, expect, it } from "vitest";
import { linkIndexOf } from "@/test-support/link-trees";
import { createStandaloneEditorExtensions } from "../config";
import { editorReferenceNode } from "../extensions/at-reference";
import { insertLinkAhead } from "../extensions/at-reference/document-link-insertion";
import { commitLinkDraft, resolveLinkDraft } from "./link-commands";
import { getLinkAnswerCache } from "./link-storage";
import { linkPastedWikilinks } from "./wikilink-paste";

const HOLDER = "manuscript/volume-1/chapter-2.md";
const CH1 = "00000000-0000-4000-8000-0000000000c1";
const CH2 = "00000000-0000-4000-8000-0000000000c2";
const LIN = "00000000-0000-4000-8000-00000000001f";
const MOVED = "00000000-0000-4000-8000-0000000000ed";
const DOCUMENTS = [
  { documentId: CH2, uri: HOLDER },
  { documentId: CH1, uri: "manuscript/volume-1/chapter-1.md" },
  { documentId: LIN, uri: "kb/characters/Lin Feng.md" },
];

const live: Editor[] = [];
afterEach(() => {
  for (const editor of live.splice(0)) editor.destroy();
});

function editor(content = "<p>Kael waits.</p>", projectId = "project-1"): Editor {
  const created = new Editor({ extensions: createStandaloneEditorExtensions(), content });
  live.push(created);
  getLinkAnswerCache(created)?.registerResolver(
    {
      index: linkIndexOf(DOCUMENTS),
      remote: async (questions) => questions.map(() => null),
    },
    { baseUri: HOLDER, projectId },
  );
  return created;
}

type Stored = { text: string; ref: string | null; href: string };

function links(target: Editor): Stored[] {
  const out: Stored[] = [];
  target.state.doc.descendants((node) => {
    if (node.type.name === "reference") {
      const ref = node.attrs.ref as string | null;
      out.push({
        text: String(node.attrs.label ?? ""),
        ref: ref?.startsWith("ahead:") ? "ahead:*" : ref,
        href: String(node.attrs.href ?? ""),
      });
      return false;
    }
    const mark = node.marks.find((candidate) => candidate.type.name === "link");
    if (!mark || !node.text) return;
    const ref = mark.attrs.ref as string | null;
    out.push({
      text: node.text,
      ref: ref?.startsWith("ahead:") ? "ahead:*" : ref,
      href: mark.attrs.href,
    });
  });
  return out;
}

function ctrlK(target: Editor, from: number, to: number, href: string): Stored[] {
  target.commands.setTextSelection({ from, to });
  commitLinkDraft(target, resolveLinkDraft(target), { text: "", href });
  return links(target);
}

function paste(target: Editor, text: string, html = ""): Stored[] {
  const event = new Event("paste", { bubbles: true, cancelable: true });
  const data: Record<string, string> = {
    "text/plain": text,
    ...(html ? { "text/html": html } : {}),
  };
  Object.defineProperty(event, "clipboardData", {
    value: { types: Object.keys(data), getData: (type: string) => data[type] ?? "" },
  });
  target.view.dom.dispatchEvent(event);
  return links(target);
}

function wikilinks(text: string): Stored[] {
  const target = editor();
  const slice = new Slice(
    target.schema.nodes.paragraph.create(null, target.schema.text(text)).content,
    0,
    0,
  );
  const linked = linkPastedWikilinks(slice, target.schema, {
    holderUri: HOLDER,
    targets: DOCUMENTS,
    linkAhead: (name) => ({ uri: `manuscript/volume-1/${name}.md` }),
  });
  target.commands.insertContentAt(1, linked.content.toJSON());
  return links(target);
}

const STALE = '<p><a data-meridian-link="/manuscript/volume-1/old-name.md">Kael</a> waits.</p>';

it("assigns what each producer writes", () => {
  const rows: [string, () => Stored[], Stored[]][] = [
    [
      "@ document row: doc ref at its full address",
      () => {
        const target = editor();
        const node = editorReferenceNode(target.schema, {
          kind: "file",
          rowId: `file:${LIN}`,
          label: "Lin",
          location: "Characters",
          fileKind: "document",
          action: {
            type: "select",
            reference: {
              kind: "document",
              label: "Lin",
              documentId: LIN,
              uri: "kb/characters/Lin Feng.md",
              fileType: "markdown",
              authority: { kind: "project", projectId: "project-1" },
            },
          },
        });
        if (node) target.commands.insertContentAt({ from: 1, to: 5 }, node);
        return links(target);
      },
      [{ text: "Lin", ref: `doc:${LIN}`, href: "/kb/characters/Lin Feng.md" }],
    ],
    [
      "@ link-ahead row: ahead ref at the codec name",
      () => {
        const target = editor();
        insertLinkAhead(
          target,
          { from: 1, to: 5 },
          {
            label: "Nine",
            uri: "manuscript/volume-1/chapter-9.md",
          },
        );
        return links(target);
      },
      [{ text: "Nine", ref: "ahead:*", href: "/manuscript/volume-1/chapter-9.md" }],
    ],
    [
      "Ctrl+K new link to an indexed relative path: doc ref, absolute, suffix kept",
      () => ctrlK(editor(), 1, 5, "chapter-1.md#scene"),
      [{ text: "Kael", ref: `doc:${CH1}`, href: "/manuscript/volume-1/chapter-1.md#scene" }],
    ],
    [
      "Ctrl+K new link to an external URL: no ref, as written",
      () => ctrlK(editor(), 1, 5, "https://example.com/kael"),
      [{ text: "Kael", ref: null, href: "https://example.com/kael" }],
    ],
    [
      "Ctrl+K unchanged submit: the link keeps its ref and stored href",
      () => {
        const target = editor(STALE);
        target.view.dispatch(
          target.state.tr.setNodeMarkup(1, undefined, {
            href: "/manuscript/volume-1/old-name.md",
            title: null,
            ref: `doc:${MOVED}`,
            label: "Kael",
          }),
        );
        return ctrlK(target, 1, 2, "/manuscript/volume-1/old-name.md");
      },
      [{ text: "Kael", ref: `doc:${MOVED}`, href: "/manuscript/volume-1/old-name.md" }],
    ],
    [
      "Ctrl+K retarget to an unwritten address: a fresh ahead ref",
      () => {
        const target = editor(STALE);
        target.view.dispatch(
          target.state.tr.setNodeMarkup(1, undefined, {
            href: "/manuscript/volume-1/old-name.md",
            title: null,
            ref: `doc:${MOVED}`,
            label: "Kael",
          }),
        );
        return ctrlK(target, 1, 2, "chapter-7");
      },
      [{ text: "Kael", ref: "ahead:*", href: "/manuscript/volume-1/chapter-7.md" }],
    ],
    [
      "[[…]] paste hit: doc ref by catalog id",
      () => wikilinks("[[Lin Feng]]"),
      [{ text: "Lin Feng", ref: `doc:${LIN}`, href: "/kb/characters/Lin Feng.md" }],
    ],
    [
      "[[…]] paste miss: ahead ref at the link-ahead address",
      () => wikilinks("[[chapter-9#Gate]]"),
      [{ text: "chapter-9", ref: "ahead:*", href: "/manuscript/volume-1/chapter-9.md#Gate" }],
    ],
    [
      "Markdown paste: indexed, unwritten and external links each assigned by pass 3",
      () =>
        paste(
          editor("<p></p>"),
          "[One](chapter-1.md), [Nine](chapter-9) and [Web](https://example.com).",
        ),
      [
        { text: "One", ref: `doc:${CH1}`, href: "/manuscript/volume-1/chapter-1.md" },
        { text: "Nine", ref: "ahead:*", href: "/manuscript/volume-1/chapter-9.md" },
        { text: "Web", ref: null, href: "https://example.com" },
      ],
    ],
  ];
  const richPaste = (projectId: string) => {
    const source = editor(STALE);
    source.view.dispatch(
      source.state.tr.setNodeMarkup(1, undefined, {
        href: "/manuscript/volume-1/old-name.md",
        title: null,
        ref: `doc:${MOVED}`,
        label: "Kael",
      }),
    );
    source.commands.setTextSelection({ from: 1, to: 2 });
    const { dom, text } = source.view.serializeForClipboard(source.state.selection.content());
    return paste(editor("<p></p>", projectId), text, dom.innerHTML);
  };
  rows.push(
    [
      "rich paste in the same project keeps the ref at its address",
      () => richPaste("project-1"),
      [{ text: "Kael", ref: `doc:${MOVED}`, href: "/manuscript/volume-1/old-name.md" }],
    ],
    [
      "rich paste into another project assigns fresh from the address",
      () => richPaste("project-2"),
      [{ text: "Kael", ref: "ahead:*", href: "/manuscript/volume-1/old-name.md" }],
    ],
  );
  for (const [label, produce, expected] of rows) {
    expect.soft(produce(), label).toEqual(expected);
  }
});
