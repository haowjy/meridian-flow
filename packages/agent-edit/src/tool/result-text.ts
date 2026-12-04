import { splitDocumentFile } from "../document-address.js";
import type { DocumentView } from "../view/document-view.js";
import { documentViewForResult } from "../view/result-view.js";
import type {
  AgentEditBlockGroup,
  AgentEditBlockItem,
  AgentEditConcurrentListing,
  AgentEditCopy,
  AgentEditResultV1,
} from "./model-result.js";

export type ResultFormatPolicy = "current" | "compact-echo" | "terse";

export function renderAgentEditResult(
  result: AgentEditResultV1,
  policy: ResultFormatPolicy = "current",
): string {
  const view = documentViewForResult(result.documentView);
  if (policy !== "current") {
    return renderCompactResult(result, view, policy);
  }
  const groups = result.blocks ?? [];
  const sentence = leadingSentence(result);
  const sections = [
    [
      sentence,
      ...(result.notice ? [result.notice] : []),
      ...pendingLine(result),
      statusLine(result),
      ...notes(view, result),
    ].join("\n"),
  ];
  if (result.message && result.message !== sentence) sections.push(result.message);
  const body = bodyLines(view, groups, outlineFile(result));
  if (body.length > 0) sections.push(body.join("\n"));
  if (result.concurrent) sections.push(concurrentLines(view, result.concurrent).join("\n"));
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
  return sections.join("\n\n");
}

function renderCompactResult(
  result: AgentEditResultV1,
  view: DocumentView,
  policy: "compact-echo" | "terse",
): string {
  const groups = result.blocks ?? [];
  const head = compactHeader(result);
  const headerLines = [
    head,
    ...(result.notice ? [result.notice] : []),
    ...pendingLine(result),
    ...compactNotes(view, result),
  ];
  const sections = [headerLines.join("\n")];
  if (result.message && result.message !== head) sections.push(result.message);
  const isSuccessMutation =
    (result.status === "success" || result.status === "reconciled") &&
    result.command !== "read" &&
    !result.unchanged;
  const includeBody = policy === "compact-echo" || !isSuccessMutation;
  if (includeBody) {
    const body = bodyLines(view, groups, outlineFile(result));
    if (body.length > 0) sections.push(body.join("\n"));
  }
  if (result.concurrent) sections.push(compactConcurrentLines(view, result.concurrent).join("\n"));
  return sections.join("\n\n");
}

function compactHeader(result: AgentEditResultV1): string {
  const { command, path, status, message } = result;
  if (status !== "success" && status !== "reversed" && status !== "reconciled") {
    if (message && /^[A-Z][^\n]*[.!?]$/.test(message)) return message;
    return `${command} failed (${result.reason ?? status}).`;
  }
  const target = path ?? "document";
  if (result.unchanged) return `Left ${target} unchanged.`;
  const draft = result.destination === "draft" ? `; ${writeVersion(result)}` : "";
  if (command === "read") {
    if (result.read?.format === "edits" || result.read?.format === "changes") {
      return `Read ${result.read.format} of ${target}${draft}.`;
    }
    const count = documentItems(result.blocks ?? []).length;
    const total = result.read?.documentBlocks;
    const span = total !== undefined && total > count ? `${count} of ${total} blocks` : `${count} blocks`;
    return `Read ${target} (${span}${draft}).`;
  }
  if (command === "edit" || command === "replace" || command === "insert" || command === "remove") {
    const count = result.write?.replacements;
    const parts = [
      ...(count !== undefined ? [`${count} ${count === 1 ? "edit" : "edits"}`] : []),
      ...(result.write?.id ? [result.write.id] : []),
      ...(draft ? [writeVersion(result)] : []),
    ];
    return parts.length ? `Edited ${target} (${parts.join(", ")}).` : `Edited ${target}.`;
  }
  if (command === "copy") {
    const [source] = copiedSources(result);
    const id = result.write?.id ? `, ${result.write.id}` : "";
    return source ? `Copied ${source.from} to ${target} (${id.replace(/^, /, "")}).` : `Copied to ${target}.`;
  }
  return leadingSentence(result);
}

function compactNotes(view: DocumentView, result: AgentEditResultV1): string[] {
  const lines: string[] = [];
  const removed = result.write?.deletedHashes ?? [];
  if (removed.length > 0) lines.push(`removed: ${view.labelList(removed)}`);
  if (result.documentEmpty) lines.push("document is now empty.");
  return lines;
}

function compactConcurrentLines(
  view: DocumentView,
  listing: AgentEditConcurrentListing,
): string[] {
  const unit = view.name === "plain" ? "blocks " : "";
  return listing.groups.flatMap((group) => {
    const who = group.author === "the user" ? "user" : group.author;
    const changed = group.changed ?? [];
    const did = [
      ...(changed.length ? [`changed ${unit}${view.labelList(changed)}`] : []),
      ...(group.removed?.length ? [`removed ${unit}${view.labelList(group.removed)}`] : []),
    ];
    return [
      ...(did.length ? [`${who} ${did.join(" and ")}.`] : []),
      ...(group.overwritten?.length
        ? [`${who} changed ${unit}${view.labelList(group.overwritten)} (removed by your edit).`]
        : []),
    ];
  });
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

function notes(view: DocumentView, result: AgentEditResultV1): string[] {
  const lines: string[] = [];
  const removed = result.write?.deletedHashes ?? [];
  if (removed.length > 0) lines.push(`removed: ${view.labelList(removed)}`);
  if (result.status === "reconciled") {
    lines.push("later edits were kept.");
  }
  if (result.documentEmpty) lines.push("document is now empty.");
  if (result.unchanged) lines.push(UNCHANGED_NOTE);
  return lines;
}

function concurrentLines(view: DocumentView, listing: AgentEditConcurrentListing): string[] {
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

function outlineFile(result: AgentEditResultV1): string | undefined {
  if (result.read?.format !== "outline" || !result.path) return undefined;
  return splitDocumentFile(result.path).filePath;
}

function bodyLines(
  view: DocumentView,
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
