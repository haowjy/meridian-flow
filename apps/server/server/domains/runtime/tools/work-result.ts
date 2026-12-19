import {
  ambiguousDraftMessage,
  type DraftItem,
  draftNotFoundMessage,
  noWorkDraftsMessage,
} from "@meridian/contracts/drafts";
import { formatHandleLabel, UNTITLED_CHAT_LABEL } from "@meridian/contracts/handles";
import { sourceAddress } from "@meridian/contracts/protocol";
import type { JsonObject, JsonValue } from "@meridian/contracts/threads";
import { writeTargetLine } from "../loop/prompt/work-context.js";
import { formatUtc } from "./ls-result.js";

export interface ModelWork {
  handle: string | null;
  name: string;
  goal: string | null;
  status: string | null;
  archivedAt: string | null;
  createdAt: string;
  updatedAt: string;
  lastActivityAt: string | null;
  pendingDocumentCount: number;
  pendingFolderCount: number;
}

export interface WorkShowResult {
  work: ModelWork;
  draftLabels?: string[];
  recentThreads: { ref: string | null; title: string | null; updatedAt: string | Date }[];
  drafts: {
    documentName: string | null;
    contextLocation: DraftItem["contextLocation"];
    createdDocument?: boolean;
  }[];
}

const LIST_GOAL_LENGTH = 60;

const DONE: Record<string, (ref: string) => string> = {
  create: (ref) =>
    `Created ${ref}. This chat's Work didn't change; run work switch with ${ref} to move into it.`,
  update: (ref) => `Updated ${ref}.`,
  archive: (ref) => `Archived ${ref}.`,
  unarchive: (ref) => `Unarchived ${ref}.`,
  delete: (ref) => `Deleted ${ref}.`,
};

function renderWorkList(works: ModelWork[], archived: boolean, verbose: boolean): string {
  if (works.length === 0) return archived ? "No archived Works." : "No Works.";
  return works.map((work) => workLines(work, verbose, LIST_GOAL_LENGTH)).join("\n");
}

export function renderWorkResult(value: JsonValue, input: JsonObject): string {
  const verbose = input.verbose === true;
  const command = typeof input.command === "string" ? input.command : "";
  if (command === "list" && isObject(value) && Array.isArray(value.works)) {
    const body = renderWorkList(
      value.works as unknown as ModelWork[],
      input.archived === true,
      verbose,
    );
    const currentWorkHandle =
      typeof value.currentWorkHandle === "string" ? value.currentWorkHandle : null;
    const targetLabel = typeof value.targetLabel === "string" ? value.targetLabel : null;
    if (targetLabel === null && value.currentWorkHandle === undefined) return body;
    const footer = `${currentWorkHandle ? `Current Work: ${currentWorkHandle}` : "Not in a Work"} · ${writeTargetLine(targetLabel, value.archived === true)}`;
    const nextReplyLine =
      typeof value.nextReply === "string" ? `Next reply: ${value.nextReply}` : undefined;
    return [body, [footer, nextReplyLine].filter(Boolean).join("\n")].join("\n\n");
  }
  if (command === "show" && isObject(value) && isObject(value.work)) {
    return renderShow(value as unknown as WorkShowResult, verbose);
  }
  if (command === "drafts" && isObject(value)) {
    const nextReplyLine =
      typeof value.nextReply === "string" ? `Next reply: ${value.nextReply}` : undefined;
    if (value.noWork === true) {
      return [noWorkDraftsMessage("this chat"), nextReplyLine].filter(Boolean).join("\n");
    }
    const items = Array.isArray(value.drafts) ? value.drafts : [];
    const lines = items
      .map((item) => {
        if (!isObject(item) || typeof item.label !== "string") return "";
        const docs = typeof item.pendingDocumentCount === "number" ? item.pendingDocumentCount : 0;
        const folders = typeof item.pendingFolderCount === "number" ? item.pendingFolderCount : 0;
        const status = pending(docs, folders) ?? "no pending changes";
        return `${item.label}${item.current === true ? " (current)" : ""} — ${status}`;
      })
      .filter(Boolean);
    const targetLabel = typeof value.targetLabel === "string" ? value.targetLabel : null;
    return [
      lines.length > 0 ? lines.join("\n") : "No drafts.",
      writeTargetLine(targetLabel, value.archived === true),
      nextReplyLine,
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (
    (command === "write_into" || command === "switch") &&
    isObject(value) &&
    typeof value.nowWritesTo === "string"
  ) {
    const created =
      value.outcome === "created" && typeof value.targetLabel === "string"
        ? `Created ${value.targetLabel}. `
        : "";
    return [`${created}${carryOn(value.nowWritesTo)}`, draftLabelLine(value.draftLabels)]
      .filter(Boolean)
      .join("\n");
  }
  if (command === "write_into" && isObject(value) && typeof value.outcome === "string") {
    const immediate = value.applies === "immediate";
    const pinnedTarget =
      !immediate && typeof value.pinnedTarget === "string" ? value.pinnedTarget : null;
    const timing = targetTiming(value, pinnedTarget);
    if (value.outcome === "no_work") {
      return pinnedTarget
        ? `${noWorkDraftsMessage("this chat")} This reply still writes to ${pinnedTarget}.`
        : noWorkDraftsMessage("this chat");
    }
    if (value.outcome === "created" && typeof value.targetLabel === "string") {
      return `Created ${value.targetLabel} and set this chat's write target to ${value.targetLabel}. ${timing}`;
    }
    if (value.outcome === "switched" && typeof value.targetLabel === "string") {
      return `This chat's write target is now ${value.targetLabel}. ${timing}`;
    }
    if (value.outcome === "unchanged" && typeof value.targetLabel === "string") {
      return pinnedTarget
        ? `This chat's next reply is already set to ${value.targetLabel}; this reply still writes to ${pinnedTarget}.`
        : `This chat is already writing to ${value.targetLabel}.`;
    }
    if (value.outcome === "archived") {
      const current =
        typeof value.currentTargetLabel === "string" ? value.currentTargetLabel : "Auto-apply";
      const diverted =
        current === "Auto-apply" ? ", diverted to a draft until the writer unarchives it" : "";
      return `This Work is archived, so this chat stays on ${current}${diverted}. Unarchive it with work unarchive or switch to another Work (work switch).`;
    }
    if (value.outcome === "work_moved") {
      const destination = workDestination(value);
      const current =
        typeof value.currentTargetLabel === "string" ? value.currentTargetLabel : "Auto-apply";
      const targetPart = immediate
        ? `it now writes to ${current}.`
        : `from the next reply it writes to ${current}.`;
      const pinnedNote = pinnedTarget ? ` This reply still writes to ${pinnedTarget}.` : "";
      return [
        `This chat moved to ${destination}, so ${targetPart}${pinnedNote}`,
        draftLabelLine(value.draftLabels),
      ]
        .filter(Boolean)
        .join("\n");
    }
    if (value.outcome === "ambiguous" && typeof value.requested === "string") {
      const matches = Array.isArray(value.matches)
        ? value.matches.filter((entry): entry is string => typeof entry === "string")
        : [];
      const current =
        typeof value.currentTargetLabel === "string" ? value.currentTargetLabel : "Auto-apply";
      const stay = pinnedTarget
        ? `this chat's next reply stays on ${current}; this reply still writes to ${pinnedTarget}`
        : `this chat stays on ${current}`;
      return ambiguousDraftMessage(value.requested, matches, stay);
    }
    if (value.outcome === "not_found" && typeof value.requested === "string") {
      const current =
        typeof value.currentTargetLabel === "string" ? value.currentTargetLabel : "Auto-apply";
      const stay = pinnedTarget
        ? `this chat's next reply stays on ${current}; this reply still writes to ${pinnedTarget}`
        : `this chat stays on ${current}`;
      const emptyNote =
        Array.isArray(value.draftLabels) && value.draftLabels.length === 0
          ? 'This Work has no drafts yet; pass target: "new" to create one.'
          : undefined;
      const nextStep = emptyNote
        ? undefined
        : Array.isArray(value.draftLabels) && value.draftLabels.length > 0
          ? 'Pass a listed draft or target: "new".'
          : 'Run work drafts to list drafts, or pass target: "new".';
      return [
        draftNotFoundMessage(value.requested, stay, nextStep),
        emptyNote ?? draftLabelLine(value.draftLabels),
      ]
        .filter(Boolean)
        .join("\n");
    }
  }
  if (
    command === "switch" &&
    isObject(value) &&
    (typeof value.handle === "string" || value.handle === null) &&
    typeof value.name === "string"
  ) {
    const immediate = value.applies === "immediate";
    const pinnedTarget =
      !immediate && typeof value.pinnedTarget === "string" ? value.pinnedTarget : null;
    const workLabel = value.handle === null ? "None" : formatHandleLabel(value.handle, value.name);
    const targetLabel = typeof value.targetLabel === "string" ? value.targetLabel : null;
    const destTarget = targetLabel ?? "Auto-apply";
    const archived = value.archived === true;
    if (!immediate) {
      if (value.changed === false) {
        if (pinnedTarget) {
          return [
            value.handle === null
              ? `This chat's next reply is already set to leave its Work and write to ${destTarget}; this reply still writes to ${pinnedTarget}.`
              : `This chat's next reply is already set to ${workLabel} on ${destTarget}; this reply still writes to ${pinnedTarget}.`,
            draftLabelLine(value.draftLabels),
          ]
            .filter(Boolean)
            .join("\n");
        }
        return [
          value.handle === null
            ? "This chat is still not in a Work."
            : `This chat's current Work is still ${workLabel}.`,
          writeTargetLine(targetLabel, archived),
          draftLabelLine(value.draftLabels),
        ]
          .filter(Boolean)
          .join("\n");
      }
      return [
        value.handle === null
          ? `Moved this chat out of its Work; it is now not in a Work and writes to ${destTarget}. ${targetTiming(value, pinnedTarget)}`
          : `Switched this chat to ${workLabel} on ${destTarget}. ${targetTiming(value, pinnedTarget)}`,
        draftLabelLine(value.draftLabels),
      ]
        .filter(Boolean)
        .join("\n");
    }
    const suffix = value.changed === false ? "" : " Your next edit will use it.";
    return [
      value.handle === null
        ? `This chat is ${value.changed === false ? "still" : "now"} not in a Work.${suffix}`
        : `This chat's current Work is ${value.changed === false ? "still" : "now"} ${workLabel}.${suffix}`,
      writeTargetLine(targetLabel, archived),
      draftLabelLine(value.draftLabels),
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (isObject(value) && typeof value.name === "string" && command in DONE) {
    const work = value as unknown as ModelWork;
    if (value.closed === "archived")
      return `Nothing changed: ${workRef(work)} is archived, so the ${command} wasn't made. Unarchive it first with work unarchive.\n${workLines(work, verbose, LIST_GOAL_LENGTH)}`;
    if (value.closed === "deleted")
      return `Nothing changed: ${workRef(work)} is deleted, so the ${command} wasn't made.\n${workLines(work, verbose, LIST_GOAL_LENGTH)}`;
    return `${DONE[command]?.(workRef(work))}\n${workLines(work, verbose, LIST_GOAL_LENGTH)}`;
  }
  if (isObject(value) && typeof value.message === "string") return value.message;
  return JSON.stringify(value);
}

function targetTiming(value: JsonObject, pinnedTarget: string | null): string {
  if (value.applies === "immediate") return "Your next edit will use it.";
  if (value.inThisReply === true) return "This reply already writes there.";
  return pinnedTarget
    ? `Applies from the next reply; this reply still writes to ${pinnedTarget}.`
    : "Applies from the next reply.";
}

function carryOn(target: string): string {
  return `This chat now writes to ${target}. Calls after this one in the batch were skipped; carry on with the task, and your edits go to ${target}.`;
}

function workDestination(value: JsonObject): string {
  return typeof value.workHandle === "string" && typeof value.workName === "string"
    ? formatHandleLabel(value.workHandle, value.workName)
    : typeof value.workName === "string"
      ? JSON.stringify(value.workName)
      : "another Work";
}

function draftLabelLine(labels: JsonValue | undefined): string | undefined {
  if (Array.isArray(labels) && labels.length) {
    const formatted = labels.filter((label): label is string => typeof label === "string");
    if (formatted.length) return `Drafts: ${formatted.join(", ")}`;
  }
}

function renderShow(result: WorkShowResult, verbose: boolean): string {
  const { work } = result;
  const sections = [
    [
      workLines(work, verbose, 0),
      work.goal ? `Goal: ${work.goal}` : null,
      draftLabelLine(result.draftLabels),
    ]
      .filter(Boolean)
      .join("\n"),
  ];
  if (result.recentThreads.length > 0) {
    sections.push(
      [
        "Recent chats:",
        ...result.recentThreads.map((thread) => {
          const notes = [verbose ? `updated ${formatUtc(thread.updatedAt)}` : undefined].filter(
            (note) => note !== undefined,
          );
          const label = thread.ref
            ? formatHandleLabel(thread.ref, thread.title, UNTITLED_CHAT_LABEL)
            : JSON.stringify(thread.title?.trim() || UNTITLED_CHAT_LABEL);
          return `  ${label}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`;
        }),
      ].join("\n"),
    );
  }
  if (result.drafts.length > 0) {
    sections.push(
      [
        "Pending documents:",
        ...result.drafts.map((draft) => {
          const name = draft.contextLocation
            ? sourceAddress(
                draft.contextLocation.scheme,
                draft.contextLocation.path.replace(/^\/+/, ""),
              ).normalized
            : (draft.documentName ?? "Untitled");
          return `  ${name}${draft.createdDocument ? " (new document)" : ""}`;
        }),
      ].join("\n"),
    );
  }
  return sections.join("\n\n");
}

function workLines(work: ModelWork, verbose: boolean, goalLength: number): string {
  const heading = formatHandleLabel(workRef(work), work.name);
  const facts = [
    work.status ? `${heading} (${work.status})` : heading,
    goalLength > 0 && work.goal ? clip(work.goal, goalLength) : undefined,
    pending(work.pendingDocumentCount, work.pendingFolderCount),
    work.archivedAt ? "(archived)" : undefined,
  ].filter((fact) => fact !== undefined);
  const line = facts.join("  ");
  if (!verbose) return line;
  const dates = [
    `created ${formatUtc(work.createdAt)}`,
    `updated ${formatUtc(work.updatedAt)}`,
    work.lastActivityAt ? `last activity ${formatUtc(work.lastActivityAt)}` : undefined,
    work.archivedAt ? `archived ${formatUtc(work.archivedAt)}` : undefined,
  ].filter((date) => date !== undefined);
  return `${line}\n  ${dates.join(", ")}`;
}

function workRef(work: Pick<ModelWork, "handle">): string {
  return work.handle ?? "none";
}

function pending(documents: number, folders: number): string | undefined {
  const parts = [
    documents > 0 ? (documents === 1 ? "1 document" : `${documents} documents`) : null,
    folders > 0 ? (folders === 1 ? "1 folder" : `${folders} folders`) : null,
  ].filter((part) => part !== null);
  return parts.length > 0 ? `${parts.join(" and ")} to review` : undefined;
}

function clip(text: string, length: number): string {
  const flat = text.replace(/\s+/gu, " ").trim();
  if (flat.length <= length) return flat;
  const cut = flat.slice(0, length + 1);
  const space = cut.lastIndexOf(" ");
  return `${(space > length / 2 ? cut.slice(0, space) : flat.slice(0, length)).trimEnd()}…`;
}

function isObject(value: JsonValue | undefined): value is JsonObject {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
