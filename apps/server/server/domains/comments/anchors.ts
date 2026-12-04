import { createHash } from "node:crypto";
import type { LoroDocument } from "@meridian/agent-edit/integration";
import { parseLinkRef } from "@meridian/contracts";
import type { CommentLinkSpan, CommentRange } from "@meridian/contracts/comments";
import type { BlockId, ShapeBlock, ShapeOp } from "@meridian/document-model";

type TextBlock = Extract<ShapeBlock, { kind: "text" }>;
type Link = { href: string; ref: string | null };
type Run = CommentLinkSpan & { text: string; link: Link | null; eligible: boolean };
export type UndoSpan = CommentLinkSpan & { fingerprint: string; href: string };

function* textBlocks(blocks: readonly ShapeBlock[]): Iterable<TextBlock> {
  for (const block of blocks) {
    if (block.kind === "container") yield* textBlocks(block.children);
    else yield block;
  }
}

function runsOf(doc: LoroDocument, block: TextBlock): Run[] {
  const linkable = doc.docs.shape.node(block.node)?.allowsMark("link") === true;
  let to = 0;
  return block.inline.map((item) => {
    const from = to;
    const text = item.kind === "text" ? item.text : "\uFFFC";
    to += text.length;
    return {
      blockId: block.id,
      from,
      to,
      text,
      link: (item.marks.link as Link | undefined) ?? null,
      eligible: linkable && item.kind === "text" && !item.marks.code,
    };
  });
}

const joined = (runs: readonly Run[]) => runs.map(({ text }) => text).join("");
const fingerprint = (runs: readonly Run[]) =>
  createHash("sha256").update(joined(runs)).digest("hex");

function passageRange(runs: Run[][], passage: string): CommentRange | undefined {
  const lines = runs.map(joined);
  const text = lines.join("\n\n");
  const start = text.indexOf(passage);
  if (start < 0) return undefined;
  const point = (position: number) => {
    let from = 0;
    for (const [i, line] of lines.entries()) {
      if (position <= from + line.length) {
        const block = runs[i][0];
        if (block) return { blockId: block.blockId, offset: Math.max(0, position - from) };
      }
      from += line.length + 2;
    }
  };
  const from = point(start);
  const to = point(start + passage.length);
  if (from && to) return { from, to };
}

export function selection(doc: LoroDocument, range?: CommentRange, passage?: string) {
  const blocks = [...textBlocks(doc.top())];
  const runs = blocks.map((block) => runsOf(doc, block));
  const selected = range ?? (passage ? passageRange(runs, passage) : undefined);
  if (!selected) return [];
  const first = blocks.findIndex((block) => block.id === selected.from.blockId);
  const last = blocks.findIndex((block) => block.id === selected.to.blockId);
  if (first < 0 || last < 0) return [];
  const reversed = first > last || (first === last && selected.from.offset > selected.to.offset);
  const start = reversed ? last : first;
  const end = reversed ? first : last;
  const from = reversed ? selected.to.offset : selected.from.offset;
  const to = reversed ? selected.from.offset : selected.to.offset;
  return runs.slice(start, end + 1).flatMap((rows, index) =>
    rows.flatMap((run) => {
      const left = index === 0 ? Math.max(from, run.from) : run.from;
      const right = start + index === end ? Math.min(to, run.to) : run.to;
      return left < right
        ? [
            {
              ...run,
              from: left,
              to: right,
              text: run.text.slice(left - run.from, right - run.from),
            },
          ]
        : [];
    }),
  );
}

export function selectedLinkTargets(runs: readonly Run[]) {
  const targets = new Set<string>();
  for (const { link } of runs) {
    const ref = parseLinkRef(link?.ref);
    if (ref?.kind === "doc") targets.add(ref.documentId);
  }
  return targets;
}

export type AnchorSnapshot = { links: Map<string, Run[]>; text: string };

export function anchorSnapshot(doc: LoroDocument): AnchorSnapshot {
  const links = new Map<string, Run[]>();
  const lines: string[] = [];
  for (const block of textBlocks(doc.top())) {
    const runs = runsOf(doc, block);
    lines.push(joined(runs));
    for (const run of runs) {
      const ref = parseLinkRef(run.link?.ref);
      if (ref?.kind !== "doc") continue;
      const linked = links.get(ref.documentId) ?? [];
      linked.push(run);
      links.set(ref.documentId, linked);
    }
  }
  return { links, text: lines.join("\n\n") };
}

export function snippet(runs: readonly Run[]): string {
  return runs
    .map((run, i) =>
      i === 0 || runs[i - 1].blockId === run.blockId
        ? (i > 0 && runs[i - 1].to < run.from ? " … " : "") + run.text
        : `\n\n${run.text}`,
    )
    .join("");
}

export function markSelection(doc: LoroDocument, runs: readonly Run[], link: Link) {
  const eligible = runs.filter((run) => run.eligible && !run.link);
  format(doc, eligible, () => link);
  return eligible;
}

function format<T extends CommentLinkSpan>(
  doc: LoroDocument,
  spans: readonly T[],
  link: (span: T) => Link | null,
) {
  const byBlock = new Map<string, Extract<ShapeOp, { kind: "text" }>["formats"][number][]>();
  for (const span of spans) {
    const formats = byBlock.get(span.blockId) ?? [];
    formats.push({ from: span.from, to: span.to, mark: "link", value: link(span) });
    byBlock.set(span.blockId, formats);
  }
  if (byBlock.size === 0) return;
  const applied = doc.apply(
    [...byBlock].map(([block, formats]) => ({
      kind: "text",
      block: block as BlockId,
      splices: [],
      formats,
    })),
  );
  if (!applied.ok) throw new Error(applied.message);
}

export function unwrap(doc: LoroDocument, commentId: string): UndoSpan[] {
  const spans = [...textBlocks(doc.top())].flatMap((block) => {
    const runs = runsOf(doc, block);
    const mine = runs.filter((run) => run.link?.ref === `doc:${commentId}`);
    if (!mine.length) return [];
    const hash = fingerprint(runs);
    return mine.map(({ blockId, from, to, link }) => ({
      blockId,
      from,
      to,
      fingerprint: hash,
      href: link?.href ?? "",
    }));
  });
  format(doc, spans, () => null);
  return spans;
}

export function rewrap(doc: LoroDocument, commentId: string, spans: readonly UndoSpan[]) {
  const blocks = new Map(
    [...textBlocks(doc.top())].map((block) => {
      const runs = runsOf(doc, block);
      return [block.id as string, { runs, fingerprint: fingerprint(runs) }] as const;
    }),
  );
  const restored = spans.filter((span) => {
    const block = blocks.get(span.blockId);
    return (
      block?.fingerprint === span.fingerprint &&
      block.runs
        .filter((run) => run.from < span.to && run.to > span.from)
        .every((run) => run.eligible && !run.link)
    );
  });
  format(doc, restored, ({ href }) => ({ href, ref: `doc:${commentId}` }));
  return restored;
}
