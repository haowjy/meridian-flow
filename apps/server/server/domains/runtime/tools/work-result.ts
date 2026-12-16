import type { DraftItem } from "@meridian/contracts/drafts";
import { sourceAddress } from "@meridian/contracts/protocol";
import type { JsonObject, JsonValue } from "@meridian/contracts/threads";
import { writeModeLine } from "../loop/prompt/work-context.js";
import { formatUtc } from "./ls-result.js";

type WriteMode = Parameters<typeof writeModeLine>[0];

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
  recentThreads: { title: string | null; updatedAt: string | Date }[];
  drafts: {
    documentName: string | null;
    contextLocation: DraftItem["contextLocation"];
    createdDocument?: boolean;
  }[];
}

const LIST_GOAL_LENGTH = 60;

const DONE: Record<string, (ref: string) => string> = {
  create: (ref) => `Created ${ref}.`,
  update: (ref) => `Updated ${ref}.`,
  archive: (ref) => `Archived ${ref}.`,
  unarchive: (ref) => `Unarchived ${ref}.`,
  delete: (ref) => `Deleted ${ref}; restorable for 30 days.`,
};

function isAiWriteMode(value: JsonValue | undefined): value is WriteMode {
  return value === "direct" || value === "draft";
}

function writeModeLabel(mode: WriteMode): string {
  return mode === "draft" ? "draft" : "auto-apply";
}

function renderWorkList(works: ModelWork[], archived: boolean, verbose: boolean): string {
  if (works.length === 0) return archived ? "No archived Works." : "No Works.";
  return works.map((work) => workLines(work, verbose, LIST_GOAL_LENGTH)).join("\n");
}

export function renderWorkResult(value: JsonValue, input: JsonObject): string {
  const verbose = input.verbose === true;
  const command = typeof input.command === "string" ? input.command : "";
  if (command === "list") {
    if (Array.isArray(value)) {
      return renderWorkList(value as unknown as ModelWork[], input.archived === true, verbose);
    }
    if (isObject(value) && Array.isArray(value.works)) {
      const body = renderWorkList(
        value.works as unknown as ModelWork[],
        input.archived === true,
        verbose,
      );
      const currentWorkHandle =
        typeof value.currentWorkHandle === "string" ? value.currentWorkHandle : null;
      const writeMode = isAiWriteMode(value.writeMode) ? value.writeMode : null;
      const effectiveWriteMode = isAiWriteMode(value.effectiveWriteMode)
        ? value.effectiveWriteMode
        : writeMode;
      if (!effectiveWriteMode) return body;
      const pendingSuffix =
        writeMode && effectiveWriteMode !== writeMode ? " (takes effect next reply)" : "";
      const footer = `Current Work: ${currentWorkHandle ?? "None"} · ${writeModeLine(effectiveWriteMode)}${pendingSuffix}`;
      return [
        body,
        [footer, draftLabelLine(value.currentDraftLabels)].filter(Boolean).join("\n"),
      ].join("\n\n");
    }
  }
  if (command === "show" && isObject(value) && isObject(value.work)) {
    return renderShow(value as unknown as WorkShowResult, verbose);
  }
  if (command === "write_mode" && isObject(value) && isAiWriteMode(value.mode)) {
    if (typeof value.note === "string") return value.note;
    const label = writeModeLabel(value.mode);
    if (value.applies === "immediate") {
      return `AI write mode is now ${label}. Your next edit will use it.`;
    }
    return `AI write mode will change to ${label} from the next reply.`;
  }
  if (command === "drafts" && isObject(value)) {
    if (value.noWork === true) {
      return "No Work has no drafts; this chat writes straight to the text (auto-apply).";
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
    return [
      lines.length > 0 ? lines.join("\n") : "No drafts.",
      isAiWriteMode(value.writeMode) ? writeModeLine(value.writeMode) : undefined,
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (command === "draft" && isObject(value) && typeof value.outcome === "string") {
    const modeLine = isAiWriteMode(value.writeMode) ? writeModeLine(value.writeMode) : undefined;
    if (value.outcome === "no_work") {
      return "No Work has no drafts; this chat stays in auto-apply and writes straight to the text.";
    }
    if (value.outcome === "created" && typeof value.draftLabel === "string") {
      return [`Created and switched this chat to ${value.draftLabel}.`, modeLine]
        .filter(Boolean)
        .join("\n");
    }
    if (value.outcome === "switched" && typeof value.draftLabel === "string") {
      return [`This chat now writes to ${value.draftLabel}.`, modeLine].filter(Boolean).join("\n");
    }
    if (value.outcome === "unchanged" && typeof value.draftLabel === "string") {
      return [`This chat is already on ${value.draftLabel}.`, modeLine].filter(Boolean).join("\n");
    }
    if (value.outcome === "archived") {
      const current =
        typeof value.currentDraftLabel === "string" ? value.currentDraftLabel : "its current draft";
      return `This Work is archived, so this chat stays on ${current}.`;
    }
    if (value.outcome === "ambiguous" && typeof value.requested === "string") {
      const matches = Array.isArray(value.matches)
        ? value.matches.filter((entry): entry is string => typeof entry === "string")
        : [];
      const current =
        typeof value.currentDraftLabel === "string" ? value.currentDraftLabel : "its current draft";
      return `${JSON.stringify(value.requested)} matches more than one draft (${matches.join(", ")}); this chat stays on ${current}.`;
    }
    if (value.outcome === "not_found" && typeof value.requested === "string") {
      const current =
        typeof value.currentDraftLabel === "string" ? value.currentDraftLabel : "its current draft";
      return [
        `No draft matched ${JSON.stringify(value.requested)}; this chat stays on ${current}.`,
        draftLabelLine(value.draftLabels),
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
    const current =
      value.handle === null ? "None" : `${JSON.stringify(value.name)} (${value.handle})`;
    return [
      `This chat's current Work is ${value.changed === false ? "still" : "now"} ${current}.`,
      isAiWriteMode(value.writeMode) ? writeModeLine(value.writeMode) : undefined,
      draftLabelLine(value.draftLabels),
    ]
      .filter(Boolean)
      .join("\n");
  }
  if (isObject(value) && typeof value.name === "string" && command in DONE) {
    const work = value as unknown as ModelWork;
    if (value.closed === "archived" || value.closed === "deleted")
      return `Nothing changed: ${workRef(work)} is ${value.closed}, so the ${command} wasn't made.\n${workLines(work, verbose, LIST_GOAL_LENGTH)}`;
    return `${DONE[command]?.(workRef(work))}\n${workLines(work, verbose, LIST_GOAL_LENGTH)}`;
  }
  if (isObject(value) && typeof value.message === "string") return value.message;
  return JSON.stringify(value);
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
          const title = thread.title?.trim() || "Untitled chat";
          return `  ${title}${notes.length > 0 ? ` (${notes.join(", ")})` : ""}`;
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
  const name = work.status ? `${work.name} (${work.status})` : work.name;
  const facts = [
    workRef(work),
    name,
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
