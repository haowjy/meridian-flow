import { documentViewForResult } from "../view/result-view.js";
import type {
  AgentEditBlockGroup,
  AgentEditBlockItem,
  AgentEditConcurrentListing,
  AgentEditCopy,
  AgentEditReadTruncation,
  AgentEditResultV1,
} from "./model-result.js";

type ResultView = ReturnType<typeof documentViewForResult>;

export function renderAgentEditResult(result: AgentEditResultV1): string {
  const view = documentViewForResult(result.documentView);
  const groups = result.blocks ?? [];
  const compact = result.documentView === "numbered" && !result.tree && !result.file;
  const sentence = compact ? compactHeader(view, result) : leadingSentence(result);
  const sections = [
    compact
      ? sentence
      : [
          sentence,
          ...(result.notice ? [result.notice] : []),
          ...pendingLine(result),
          statusLine(result),
          ...notes(view, result),
        ].join("\n"),
  ];
  if (result.message && result.message !== sentence) sections.push(result.message);
  const body = bodyLines(view, groups, result.read?.format === "outline" ? "outline" : undefined);
  if (body.length > 0) sections.push(body.join("\n"));
  if (result.read?.truncated)
    sections.push(readTruncationFooter(result.read.truncated, result.read.documentBlocks));
  if (result.concurrent) {
    const lines = compact
      ? compactConcurrent(view, result.concurrent)
      : concurrentLines(view, result.concurrent);
    if (lines.length) sections.push(lines.join("\n"));
  }
  const notMoved = result.tree?.notMoved;
  if (notMoved?.length) sections.push(`not moved: ${notMoved.join("; ")}`);
  for (const copy of result.tree?.copied ?? [])
    sections.push(`copied to ${copy.to}; the original is still at ${copy.from}`);
  for (const group of result.tree?.concurrent ?? [])
    sections.push(
      [
        `concurrent tree changes by ${group.author}:`,
        ...group.lines.map((line) => `  ${line}`),
      ].join("\n"),
    );
  if (result.write?.newAheadLinks?.length) {
    sections.push(
      `new links to documents that don't exist yet: ${result.write.newAheadLinks.join(", ")}`,
    );
  }
  return sections.join("\n\n");
}

function compactHeader(view: ResultView, result: AgentEditResultV1): string {
  const { command, path, status, write, read } = result;
  if (status !== "success" && status !== "reversed" && status !== "reconciled")
    return result.message ?? leadingSentence(result);

  const draft = writeVersion(
    read ? { destination: read.version, draftWork: read.draftWork } : result,
  );
  const target = path ?? "the document";
  const details: string[] = [];
  if (command === "read" && (read?.format === "full" || read?.format === "outline")) {
    const items = documentItems(result.blocks ?? []);
    const total = read.documentBlocks;
    details.push(
      read.format === "outline"
        ? `outline, ${blockCount(items.length)}`
        : total !== undefined && total > items.length && items.length
          ? `${items.length === 1 ? "block" : "blocks"} ${view.labelList(items.map(({ hash }) => hash))} of ${total}`
          : blockCount(items.length),
    );
  }
  if (write?.editCount !== undefined)
    details.push(`${write.editCount} edit${write.editCount === 1 ? "" : "s"}`);
  if (write?.id) details.push(write.id);
  if (draft && !result.unchanged && (!read || draft.startsWith("draft"))) details.push(draft);
  const sent = leadingSentence(result);
  const action =
    command === "edit" && !result.unchanged ? `Edited ${target}` : sent.replace(/\.$/, "");
  const header = result.notice ?? `${action}${details.length ? ` (${details.join(", ")})` : ""}.`;
  const tail = [];
  for (const { from, blocks } of copiedSources(result)) {
    tail.push(`Copied ${blocks === undefined ? "from" : `${blockCount(blocks)} from`} ${from}.`);
  }
  if (write?.removedCount) {
    tail.push(`removed: ${pastBlocks(view, write.deletedHashes ?? [], write.removedCount)}.`);
  }
  if (result.documentEmpty) tail.push("Document is now empty.");
  if (result.originalFile) {
    tail.push(`Original file: ${result.originalFile.filename} (${result.originalFile.url}).`);
  }
  if (status === "reconciled") tail.push("Later edits were kept.");
  for (const { first, last, by } of write?.shifts ?? []) {
    const span =
      last === undefined ? `${first}+` : last === first ? String(first) : `${first}-${last}`;
    tail.push(`${span} shifted ${by > 0 ? "+" : ""}${by}.`);
  }
  return [header, ...tail].join(" ");
}

function compactConcurrent(view: ResultView, { groups }: AgentEditConcurrentListing): string[] {
  return groups.flatMap(({ author, changed, removed, overwritten }) => {
    const who = author === "the user" ? "user" : author;
    return [
      ...(changed?.length ? [`${who} changed ${view.labelList(changed)}.`] : []),
      ...(removed?.length ? [`${who} removed ${pastBlocks(view, removed)}.`] : []),
      ...(overwritten?.length
        ? [`${who} changed ${pastBlocks(view, overwritten)}, which your edit removed.`]
        : []),
    ];
  });
}

function pastBlocks(view: ResultView, labels: readonly string[], count = labels.length): string {
  return `${blockCount(count)}${labels.length ? ` (was ${view.labelList(labels)})` : ""}`;
}

function leadingSentence(result: AgentEditResultV1): string {
  const { command, path, status, message } = result;
  if (status !== "success" && status !== "reversed" && status !== "reconciled") {
    if (message && /^[A-Z][^\n]*[.!?]$/.test(message)) return message;
    return `The ${command === "unknown" ? "document" : command} command ${status === "partial" ? "completed in part" : "did not complete"}.`;
  }
  if (result.unchanged) return path ? `Left ${path} unchanged.` : "Nothing changed.";
  if (result.tree?.already) return path ? `Left ${path} unchanged.` : "Nothing changed.";
  const target = path ?? "the document";
  switch (command) {
    case "read":
      if (result.read?.format === "edits") return `Listed edits to ${target}.`;
      if (result.read?.format === "changes") return `Read changes to ${target}.`;
      return `Read ${target}.`;
    case "edit":
    case "replace":
    case "insert":
    case "remove": {
      const count = result.write?.replacements;
      const detail = count === undefined ? "" : ` (${count} replacement${count === 1 ? "" : "s"})`;
      return `Edited ${target}${detail}.`;
    }
    case "create":
      return path ? `Wrote ${path}.` : "Created the folder.";
    case "copy": {
      const [source] = copiedSources(result);
      return source ? `Copied ${source.from} to ${target}.` : `Copied to ${target}.`;
    }
    case "move": {
      if (message) return message;
      const copied = result.tree?.copied;
      if (copied?.length === 1 && !result.tree?.moved)
        return `Copied ${copied[0].from} to ${copied[0].to}.`;
      if (path) return `Moved to ${path}.`;
      return "Moved the requested files.";
    }
    case "delete":
      return path ? `Deleted ${path}.` : "Moved to Trash.";
    case "restore":
      return path ? `Restored ${path}.` : "Restored from Trash.";
    case "undo":
    case "revert":
      if (message && /^[A-Z][^\n]*[.!?]$/.test(message)) return message;
      return `${command === "undo" ? "Undid an edit" : "Reverted an edit"} in ${target}.`;
    default:
      return "The document command completed.";
  }
}

function statusLine(result: AgentEditResultV1): string {
  const facts = [`status: ${result.status}`];
  if (result.reason) facts.push(`reason: ${result.reason}`);
  if (result.path) facts.push(`path: ${result.path}${result.owner ? ` (${result.owner})` : ""}`);
  if (result.write?.id) facts.push(`handle: ${result.write.id}`);
  const version = writeVersion(result);
  if (version) facts.push(`version: ${version}`);
  for (const { from, blocks } of copiedSources(result))
    facts.push(
      blocks === undefined ? `copied from ${from}` : `copied: ${blockCount(blocks)} from ${from}`,
    );
  if (result.tree) facts.push(...treeFacts(result.tree));
  if (result.read) {
    const count = documentItems(result.blocks ?? []).length;
    const total = result.read.documentBlocks;
    if (result.read.format === "edits" || result.read.format === "changes")
      facts.push(`format: ${result.read.format}`);
    else
      facts.push(
        total !== undefined && total > count ? `blocks: ${count} of ${total}` : `blocks: ${count}`,
      );
    if (result.read.version)
      facts.push(
        `version: ${writeVersion({ destination: result.read.version, draftWork: result.read.draftWork })}`,
      );
    if (result.read.format === "outline") facts.push("format: outline");
  }
  return facts.join("; ");
}

function pendingLine(result: AgentEditResultV1): string[] {
  if (!result.tree?.firstDrafted || result.destination !== "draft") return [];
  return [
    "not applied yet: tree changes in this chat's draft stay out of live until the user applies them.",
  ];
}

const ALREADY_TEXT = {
  deleted: "already deleted",
  at_destination: "already at its destination",
  live: "already there",
} as const;

const LEFT_OUT_TEXT = {
  would_loop: "it would go inside itself",
  purged: "deleted for good",
} as const;

function treeFacts(tree: NonNullable<AgentEditResultV1["tree"]>): string[] {
  const facts: string[] = [];
  if (tree.moved)
    facts.push(
      tree.moved.made === tree.moved.of
        ? `moved: ${tree.moved.made}`
        : `moved: ${tree.moved.made} of ${tree.moved.of}`,
    );
  if (tree.deleted !== undefined) facts.push(`deleted: ${tree.deleted} inside`);
  if (tree.kept) facts.push(`kept: ${tree.kept}`);
  if (tree.placedAtEnd) facts.push(`placed at end: ${tree.placedAtEnd}`);
  if (tree.already) facts.push(ALREADY_TEXT[tree.already]);
  if (tree.leftOut?.length)
    facts.push(
      `left out: ${tree.leftOut.map((left) => `${left.path} (${LEFT_OUT_TEXT[left.why]})`).join("; ")}`,
    );
  return facts;
}

function copiedSources(result: AgentEditResultV1): AgentEditCopy[] {
  const { copied } = result;
  return Array.isArray(copied) ? copied : copied ? [copied] : [];
}

function blockCount(count: number): string {
  return count === 1 ? "1 block" : `${count} blocks`;
}

export function agentEditResultSummary(result: AgentEditResultV1, words?: number): string {
  const facts: string[] = [];
  if (result.status !== "success" && result.status !== "reversed") facts.push(result.status);
  if (result.write?.id) facts.push(result.write.id);
  if (words !== undefined)
    facts.push(`${words.toLocaleString("en-US")} ${words === 1 ? "word" : "words"}`);
  if (result.destination === "draft" && result.draftWork !== undefined)
    facts.push(`version: ${writeVersion(result)}`);
  const copies = copiedSources(result);
  if (copies.length && copies.every(({ blocks }) => blocks !== undefined))
    facts.push(
      `copied ${blockCount(copies.reduce((count, source) => count + (source.blocks ?? 0), 0))}`,
    );
  if (result.read) {
    const count = documentItems(result.blocks ?? []).length;
    const total = result.read.documentBlocks;
    facts.push(
      total !== undefined && total > count ? `${count} of ${total} blocks` : blockCount(count),
    );
  }
  return facts.join(", ");
}

function writeVersion(result: Pick<AgentEditResultV1, "destination" | "draftWork">): string {
  if (result.destination === "draft" && result.draftWork !== undefined)
    return result.draftWork === "/" ? "draft" : `draft (${result.draftWork})`;
  return result.destination === "live" ? "live" : "";
}

const UNCHANGED_NOTE =
  "unchanged: nothing was written; the document as you last read it already held this content.";

function notes(view: ResultView, result: AgentEditResultV1): string[] {
  const lines: string[] = [];
  const removed = result.write?.deletedHashes ?? [];
  if (removed.length > 0) lines.push(`removed: ${view.labelList(removed)}`);
  if (result.status === "reconciled") {
    lines.push("later edits were kept.");
  }
  if (result.documentEmpty) lines.push("document is now empty.");
  if (result.originalFile) {
    lines.push(`original file: ${result.originalFile.filename} (${result.originalFile.url})`);
  }
  if (result.unchanged) lines.push(UNCHANGED_NOTE);
  return lines;
}

function concurrentLines(view: ResultView, listing: AgentEditConcurrentListing): string[] {
  return listing.groups.flatMap((group) => {
    const changed = group.changed ?? [];
    const did = [
      ...(changed.length ? [`changed ${view.labelList(changed)}`] : []),
      ...(group.removed?.length ? [`removed ${view.labelList(group.removed)}`] : []),
    ];
    return [
      ...(did.length ? [`${group.author} ${did.join(" and ")} after you last read it.`] : []),
      ...(group.overwritten?.length
        ? [
            `${group.author} changed ${view.labelList(group.overwritten)}, which your write removed.`,
          ]
        : []),
    ];
  });
}

function bodyLines(
  view: ResultView,
  groups: readonly AgentEditBlockGroup[],
  outline: string | undefined,
): string[] {
  const items = groups.flatMap((group) => group.items);
  if (!outline)
    return items.flatMap((item) => [
      ...(item.gapLine === undefined ? [] : [item.gapLine]),
      view.blockLine(item.hash, item.body),
    ]);
  return items.map((item) => view.blockLine(item.hash, item.body, { section: item.section }));
}

function documentItems(groups: readonly AgentEditBlockGroup[]): AgentEditBlockItem[] {
  return groups.filter((group) => group.relation === "document").flatMap((group) => group.items);
}

function readTruncationFooter(truncated: AgentEditReadTruncation, documentBlocks?: number): string {
  const shown =
    truncated.first === truncated.last
      ? `paragraph ${truncated.first}`
      : `paragraphs ${truncated.first}–${truncated.last}`;
  const total = documentBlocks !== undefined ? ` of ${documentBlocks.toLocaleString("en-US")}` : "";
  const limit = truncated.tokenLimit.toLocaleString("en-US");
  return `Showing ${shown}${total} (~${limit}-token limit). Read on with \`in: [${truncated.next}, ${truncated.end}]\`, or use \`format: "outline"\` to jump by heading.`;
}
