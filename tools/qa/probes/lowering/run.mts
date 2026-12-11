import assert from "node:assert/strict";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import {
  createAgentEditCodecFactory,
  createEditCore,
  createReplyMutations,
  createStaticDocumentLinks,
  documentObservation,
  numberedView,
  type ObservationFrontier,
  renderAgentEditResult,
  type WriteContext,
} from "../../../../packages/agent-edit/src/integration.js";
import { createInMemoryHost } from "../../../../packages/agent-edit/src/test-support/index.js";
import { mdxCodec } from "../../../../packages/markup/src/index.js";
import { runCorpus } from "./lowering.probe.js";

const schema = buildDocumentSchema();
const markup = mdxCodec({ schema });
const host = createInMemoryHost(schema);
const core = createEditCore({
  ...host.chat(null),
  ordinals: host.ordinals,
  schema,
  codec: createAgentEditCodecFactory(markup),
  view: numberedView,
  links: createStaticDocumentLinks(),
  authorOfTurn: async () => null,
});

type Range = readonly [from: number, to: number];
type MarkedText = Record<string, string[][]>;
const cases: ReadonlyArray<{
  name: string;
  before: string;
  after: string;
  comments?: Range[];
  want?: MarkedText;
  wantLinks?: Record<string, string[]>;
}> = [
  {
    name: "a Markdown comment link follows rewritten words",
    before: "The [old dog](.comments/pacing.md) ran.",
    after: "The young hound ran.",
    wantLinks: { ".comments/pacing.md": ["young hound"] },
  },
  {
    name: "an explicit replacement link takes the place of a Markdown comment link",
    before: "The [old dog](.comments/pacing.md) ran.",
    after: "The [young hound](https://example.com/) ran.",
    wantLinks: { ".comments/pacing.md": [], "https://example.com/": ["young hound"] },
  },
  {
    name: "relabeling an internal link preserves the reference pill",
    before: "The [old dog](notes/dog.md) ran.",
    after: "The [young hound](notes/dog.md) ran.",
    wantLinks: { "notes/dog.md": ["young hound"] },
  },
  {
    name: "an omitted ordinary hyperlink does not carry",
    before: "The [old dog](https://example.com/) ran.",
    after: "The young hound ran.",
    wantLinks: { "https://example.com/": [] },
  },
  {
    name: "two comments in one change",
    before: "one, two",
    after: "three—four",
    comments: [
      [0, 3],
      [5, 8],
    ],
    want: { comment: [["three"], ["four"]] },
  },
  {
    name: "two comments on adjacent CJK",
    before: "你好",
    after: "他们",
    comments: [
      [0, 1],
      [1, 2],
    ],
    want: { comment: [["他"], ["们"]] },
  },
  {
    name: "a comment over a merged space",
    before: "one two three four",
    after: "one 2 3 four",
    comments: [[4, 13]],
    want: { comment: [["2 3"]] },
  },
  {
    name: "comments on kept and grown words",
    before: "the dog ran",
    after: "the dogs ran",
    comments: [
      [0, 3],
      [4, 7],
    ],
    want: { comment: [["the"], ["dogs"]] },
  },
  {
    name: "a comment on a deleted word",
    before: "the old dog ran",
    after: "the dog ran",
    comments: [[4, 7]],
    want: { comment: [[]] },
  },
  {
    name: "comments and formatting on grown words",
    before: "the **dog** *ran*",
    after: "the **dogs** *run*",
    comments: [
      [4, 7],
      [8, 11],
    ],
    want: { comment: [["dogs"], ["run"]], strong: [["dogs"]], em: [["run"]] },
  },
  {
    name: "format removal leaves the comment",
    before: "the **dog** *ran*",
    after: "the dogs ran",
    comments: [[4, 7]],
    want: { comment: [["dogs"]] },
  },
  {
    name: "adding formats to kept words leaves the comment",
    before: "the dog ran",
    after: "the **dog** *ran*",
    comments: [[4, 7]],
    want: { comment: [["dog"]], strong: [["dog"]], em: [["ran"]] },
  },
];

let failures = 0;
try {
  for (const [
    index,
    { name, before, after, comments = [], want = {}, wantLinks = {} },
  ] of cases.entries()) {
    try {
      const documentId = `rewrite-${index}`;
      const target = { documentId, path: `${documentId}.md` };
      const [paragraph] = markup.parse(before).blocks;
      const nodes: ReturnType<typeof schema.text>[] = [];
      let textOffset = 0;
      paragraph.forEach((node) => {
        const length = node.textContent.length;
        if (!node.isText) {
          const marks = comments.reduce(
            (marks, [start, end], id) =>
              start < textOffset + length && end > textOffset
                ? schema.marks.comment.create({ id: String(id) }).addToSet(marks)
                : marks,
            node.marks,
          );
          nodes.push(node.mark(marks));
          textOffset += length;
          return;
        }
        const cuts = [...new Set([textOffset, textOffset + length, ...comments.flat()])]
          .filter((cut) => cut >= textOffset && cut <= textOffset + length)
          .sort((a, b) => a - b);
        for (let i = 1; i < cuts.length; i++) {
          const from = cuts[i - 1];
          const to = cuts[i];
          const marks = comments.reduce(
            (marks, [start, end], id) =>
              start <= from && to <= end
                ? schema.marks.comment.create({ id: String(id) }).addToSet(marks)
                : marks,
            node.marks,
          );
          nodes.push(
            schema.text(node.textContent.slice(from - textOffset, to - textOffset), marks),
          );
        }
        textOffset += length;
      });
      await host.seed(documentId, [paragraph.type.create({ id: "paragraph" }, nodes)]);
      const frontiers: ObservationFrontier[] = [];
      const observation = async () => documentObservation(frontiers);
      const context: WriteContext = {
        threadId: "comment-probe",
        turnId: documentId,
        frontiers: {
          recording: observation,
          planning: observation,
          planningShown: async () => [],
          reply: createReplyMutations(),
        },
      };
      const read = await core.read(target, context);
      assert.ok(!read.isError && read.frontier, renderAgentEditResult(read.result));
      frontiers.push(read.frontier);
      const write = await host.command(() =>
        core.write(
          { command: "edit", ...target, edits: [{ oldText: before, newText: after }] },
          context,
        ),
      );
      assert.ok(!write.isError, renderAgentEditResult(write.result));

      const [result] = await host.live(documentId);
      assert.equal(result.textContent, markup.parse(after).blocks[0].textContent);
      const covered = (name: string, attrs?: Record<string, unknown>) => {
        const ranges: string[] = [];
        let previous = false;
        result.forEach((node) => {
          const hasMark = node.marks.some(
            (mark) =>
              mark.type.name === name &&
              (!attrs || Object.entries(attrs).every(([key, value]) => mark.attrs[key] === value)),
          );
          if (hasMark && previous) ranges[ranges.length - 1] += node.textContent;
          else if (hasMark) ranges.push(node.textContent);
          previous = hasMark;
        });
        return ranges;
      };
      assert.deepEqual(
        comments.map((_, id) => covered("comment", { id: String(id) })),
        want.comment ?? [],
      );
      for (const name of ["strong", "em"])
        assert.deepEqual(covered(name), want[name]?.flat() ?? []);
      const linked = (href: string) => {
        const ranges: string[] = [];
        let previous = false;
        result.forEach((node) => {
          if (node.type.name === "reference") {
            previous = false;
            if (node.attrs.href === href) ranges.push(String(node.attrs.label ?? ""));
            return;
          }
          const hasMark = node.marks.some(
            (mark) => mark.type.name === "link" && mark.attrs.href === href,
          );
          if (hasMark && previous) ranges[ranges.length - 1] += node.textContent;
          else if (hasMark) ranges.push(node.textContent);
          previous = hasMark;
        });
        return ranges;
      };
      for (const [href, ranges] of Object.entries(wantLinks))
        assert.deepEqual(linked(href), ranges);
      console.log(`ok   ${name}`);
    } catch (error) {
      failures++;
      console.error(`FAIL ${name}:`, error);
    }
  }
} finally {
  await host.close();
}
runCorpus();
if (failures) process.exitCode = 1;
