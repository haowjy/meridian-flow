import { plural, t } from "@lingui/core/macro";
import type { JsonValue } from "@meridian/contracts/protocol";
import type { ToolView } from "@meridian/thread-client";
import {
  agentsSaved,
  bashFailed,
  documentTarget,
  documentToolFailed,
  documentToolReturned,
  humanizeSkillSlug,
  mcpCall,
  mcpDescribed,
  sourcePath,
  stringInput,
  type ToolCommand,
  toolCommand,
  toolInputObject,
  webFetchResult,
  workReceipt,
} from "@meridian/thread-client";
import {
  BookOpen,
  Code,
  Copy,
  FilePlus2,
  FolderInput,
  FolderTree,
  Globe,
  Layers,
  List,
  type LucideIcon,
  PenLine,
  Plug,
  Save,
  Search,
  Sparkles,
  SquareTerminal,
  Trash2,
  Undo2,
  Wrench,
} from "lucide-react";
import {
  describeModelMove,
  documentDisplayName,
  folderDisplayName,
  type OwnerNames,
} from "./document-display-name";
import { scriptPhrase } from "./script-copy";
import { workReceiptLine } from "./work-receipt-copy";

export type ToolActivityPhrase = {
  verb: string;
  parameter?: string;
};

export type ToolActivityVocabulary = {
  active: ToolActivityPhrase;
  complete: ToolActivityPhrase;
};

export type CommandExpand =
  | "none"
  | "result-preview"
  | "result-outline"
  | "submitted-content"
  | "renderer";

export type CommandDescriptor = {
  Icon: LucideIcon;
  phrases: (tool: ToolView, names?: OwnerNames) => ToolActivityVocabulary;
  failureVerb: () => string;
  pathlessTitle: (() => string) | null;
  expand: CommandExpand;
};

function tenses(active: string, complete: string): ToolActivityVocabulary {
  return { active: { verb: active }, complete: { verb: complete } };
}

function bashCommandLine(tool: ToolView): string | undefined {
  const line = stringInput(toolInputObject(tool), "command")?.trim().split("\n")[0]?.trim();
  return line ? truncatePattern(line) : undefined;
}

function ongoing(text: string): string {
  return text.endsWith("…") ? text : `${text}…`;
}

function truncatePattern(pattern: string): string {
  return pattern.length <= 60 ? pattern : `${pattern.slice(0, 59).trimEnd()}…`;
}

function workTenses(
  tool: ToolView,
  names: OwnerNames | undefined,
  active: string,
  complete: string,
): ToolActivityVocabulary {
  const receipt = workReceipt(tool);
  const line = receipt ? workReceiptLine(receipt, names) : null;
  return { active: { verb: active }, complete: { verb: line || complete } };
}

const COMMAND_DESCRIPTORS: Record<ToolCommand, CommandDescriptor> = {
  read: {
    Icon: BookOpen,
    phrases: (tool) => documentTenses(tool, t`Reading`, t`Read`),
    failureVerb: () => t`Couldn't read`,
    pathlessTitle: () => t`Read file`,
    expand: "result-preview",
  },
  skim: {
    Icon: List,
    phrases: (tool) => documentTenses(tool, t`Skimming`, t`Skimmed`),
    failureVerb: () => t`Couldn't read`,
    pathlessTitle: () => t`Read file`,
    expand: "result-outline",
  },
  create: {
    Icon: FilePlus2,
    phrases: (tool) => documentTenses(tool, t`Writing`, t`Created`),
    failureVerb: () => t`Couldn't write`,
    pathlessTitle: () => t`Created file`,
    expand: "submitted-content",
  },
  copy: {
    Icon: Copy,
    phrases: copyTenses,
    failureVerb: () => t`Couldn't copy`,
    pathlessTitle: () => t`Copied file`,
    expand: "none",
  },
  move: {
    Icon: FolderInput,
    phrases: moveTenses,
    failureVerb: () => t`Couldn't move`,
    pathlessTitle: () => t`Moved a document`,
    expand: "none",
  },
  restore: {
    Icon: Undo2,
    phrases: restoreTenses,
    failureVerb: () => t`Couldn't restore`,
    pathlessTitle: () => t`Restored a document`,
    expand: "none",
  },
  delete: {
    Icon: Trash2,
    phrases: (tool) => documentTenses(tool, t`Deleting`, t`Deleted`),
    failureVerb: () => t`Couldn't delete`,
    pathlessTitle: () => t`Deleted a document`,
    expand: "none",
  },
  edit: {
    Icon: PenLine,
    phrases: (tool) => documentTenses(tool, t`Editing`, t`Edited`),
    failureVerb: () => t`Couldn't edit`,
    pathlessTitle: () => t`Edited file`,
    expand: "submitted-content",
  },
  undo: {
    Icon: Undo2,
    phrases: () => tenses(t`Undoing…`, t`Undid`),
    failureVerb: () => t`Couldn't undo`,
    pathlessTitle: null,
    expand: "none",
  },
  grep: {
    Icon: Search,
    phrases: (tool) => {
      const input = toolInputObject(tool);
      const pattern = stringInput(input, "pattern");
      if (!pattern) return tenses(t`Searching…`, t`Searched context`);
      const quoted = `“${truncatePattern(pattern)}”`;
      return {
        active: { verb: t`Searching`, parameter: ongoing(quoted) },
        complete: { verb: t`Searched`, parameter: quoted },
      };
    },
    failureVerb: () => t`Couldn't search`,
    pathlessTitle: null,
    expand: "renderer",
  },
  list: {
    Icon: FolderTree,
    phrases: (tool) => {
      const path = stringInput(toolInputObject(tool), "path");
      if (!path) return tenses(t`Exploring folders…`, t`Explored folders`);
      const folder = folderDisplayName(path);
      return {
        active: { verb: t`Exploring`, parameter: ongoing(folder) },
        complete: { verb: t`Explored`, parameter: folder },
      };
    },
    failureVerb: () => t`Couldn't explore`,
    pathlessTitle: null,
    expand: "renderer",
  },
  skill: {
    Icon: Sparkles,
    phrases: (tool) => {
      const slug = stringInput(toolInputObject(tool), "name");
      if (!slug) return tenses(t`Invoking a skill…`, t`Invoked a skill`);
      // Keep the quotes inside the value; an apostrophe in an ICU message escapes the placeholder beside it.
      const skill = `'${humanizeSkillSlug(slug)}'`;
      return tenses(t`Invoking ${skill}…`, t`Invoked ${skill}`);
    },
    failureVerb: () => t`Couldn't run that skill`,
    pathlessTitle: null,
    expand: "none",
  },
  "work-read": {
    Icon: Layers,
    phrases: () => tenses(t`Checking Work…`, t`Checked Work`),
    failureVerb: () => t`Couldn't check Work`,
    pathlessTitle: null,
    expand: "renderer",
  },
  "work-create": {
    Icon: Layers,
    phrases: (tool, names) => workTenses(tool, names, t`Creating a Work…`, t`Created a Work`),
    failureVerb: () => t`Couldn't create a Work`,
    pathlessTitle: null,
    expand: "renderer",
  },
  "work-update": {
    Icon: Layers,
    phrases: (tool, names) => workTenses(tool, names, t`Updating a Work…`, t`Updated a Work`),
    failureVerb: () => t`Couldn't update that Work`,
    pathlessTitle: null,
    expand: "renderer",
  },
  "work-delete": {
    Icon: Layers,
    phrases: (tool, names) => workTenses(tool, names, t`Deleting a Work…`, t`Deleted a Work`),
    failureVerb: () => t`Couldn't delete that Work`,
    pathlessTitle: null,
    expand: "renderer",
  },
  "work-switch": {
    Icon: Layers,
    phrases: (tool, names) => workTenses(tool, names, t`Switching Work…`, t`Switched Work`),
    failureVerb: () => t`Couldn't switch Work`,
    pathlessTitle: null,
    expand: "renderer",
  },
  "save-agents": {
    Icon: Save,
    phrases: (tool) => {
      const outcomes = agentsSaved(tool);
      const blocked = outcomes.some((item) =>
        item.findings.some((finding) => finding.severity === "error"),
      );
      const saved = outcomes.some((item) => item.outcome === "saved");
      const complete = saved
        ? blocked
          ? t`Saved Agents, some not saved`
          : t`Saved Agents`
        : blocked
          ? t`Agents not saved`
          : t`No Agent changes to save`;
      return tenses(t`Saving Agents…`, complete);
    },
    failureVerb: () => t`Couldn't save Agents`,
    pathlessTitle: null,
    expand: "none",
  },
  "mcp-call": {
    Icon: Plug,
    phrases: (tool) => {
      const { connection, tool: name } = mcpCall(tool);
      if (!connection || !name) return tenses(t`Using a connection…`, t`Used a connection`);
      const label = mcpToolLabel(connection, name);
      return {
        active: { verb: `${connection}:`, parameter: ongoing(label) },
        complete: { verb: `${connection}:`, parameter: label },
      };
    },
    failureVerb: () => t`Couldn't use a connection`,
    pathlessTitle: null,
    expand: "renderer",
  },
  "mcp-run": {
    Icon: Code,
    phrases: (tool) => {
      const active = scriptPhrase(tool);
      return { active, complete: active };
    },
    failureVerb: () => t`Couldn't run a script`,
    pathlessTitle: null,
    expand: "renderer",
  },
  "mcp-describe": {
    Icon: Plug,
    phrases: (tool) => {
      const asked = mcpDescribed(tool);
      const [only] = asked;
      if (asked.length === 1 && only?.connection && !only.tool) {
        const name = only.connection;
        return tenses(t`Reading ${name}’s tools…`, t`Read ${name}’s tools`);
      }
      if (asked.length === 1 && only?.connection && only.tool) {
        const named = `${only.connection}: ${mcpToolLabel(only.connection, only.tool)}`;
        return {
          active: { verb: t`Reading how to use`, parameter: ongoing(named) },
          complete: { verb: t`Read how to use`, parameter: named },
        };
      }
      const count = asked.length;
      return tenses(
        t`Reading connection tools…`,
        plural(count, {
          0: "Read connection tools",
          one: "Read how to use # connection tool",
          other: "Read how to use # connection tools",
        }),
      );
    },
    failureVerb: () => t`Couldn't read a connection's tools`,
    pathlessTitle: null,
    expand: "none",
  },
  "web-search": {
    Icon: Search,
    phrases: (tool) => {
      const input = toolInputObject(tool);
      const query = stringInput(input, "query");
      if (!query) return tenses(t`Searching the web…`, t`Searched the web`);
      const site = stringInput(input, "site");
      const quoted = `“${truncatePattern(query)}”`;
      if (site) {
        return {
          active: { verb: t`Searching ${site}`, parameter: ongoing(quoted) },
          complete: { verb: t`Searched ${site}`, parameter: quoted },
        };
      }
      return {
        active: { verb: t`Searching the web`, parameter: ongoing(quoted) },
        complete: { verb: t`Searched the web`, parameter: quoted },
      };
    },
    failureVerb: () => t`Couldn't search the web`,
    pathlessTitle: null,
    expand: "renderer",
  },
  "web-fetch": {
    Icon: Globe,
    phrases: (tool) => {
      const url = stringInput(toolInputObject(tool), "url");
      const result = webFetchResult(tool.result);
      const activeTarget = url ? webUrlHostAndPath(url) : undefined;
      const completeTarget =
        result?.kind === "page"
          ? result.title || webUrlHostAndPath(result.finalUrl)
          : result?.kind === "file"
            ? result.name
            : activeTarget;
      return {
        active: activeTarget
          ? { verb: t`Reading`, parameter: ongoing(activeTarget) }
          : { verb: t`Reading page…` },
        complete: completeTarget
          ? { verb: t`Read`, parameter: completeTarget }
          : { verb: t`Read page` },
      };
    },
    failureVerb: () => t`Couldn't read`,
    pathlessTitle: null,
    expand: "renderer",
  },
  bash: {
    Icon: SquareTerminal,
    phrases: (tool) => {
      const command = bashCommandLine(tool);
      const failed = bashFailed(tool);
      if (!command)
        return tenses(t`Running a command…`, failed ? t`Command failed` : t`Ran a command`);
      return {
        active: { verb: t`Running`, parameter: ongoing(command) },
        complete: { verb: failed ? t`Command failed` : t`Ran`, parameter: command },
      };
    },
    failureVerb: () => t`Couldn't run a command`,
    pathlessTitle: null,
    expand: "renderer",
  },
  "bash-task": {
    Icon: SquareTerminal,
    phrases: (tool) => {
      const input = toolInputObject(tool);
      const action = stringInput(input, "action");
      const taskId = stringInput(input, "taskId");
      switch (action) {
        case "wait":
          return {
            active: { verb: t`Waiting on task…`, ...(taskId ? { parameter: taskId } : {}) },
            complete: { verb: t`Waited on task`, ...(taskId ? { parameter: taskId } : {}) },
          };
        case "stop":
          return {
            active: { verb: t`Stopping task…`, ...(taskId ? { parameter: taskId } : {}) },
            complete: { verb: t`Stopped task`, ...(taskId ? { parameter: taskId } : {}) },
          };
        case "unmonitor":
          return {
            active: { verb: t`Unmonitoring task…`, ...(taskId ? { parameter: taskId } : {}) },
            complete: { verb: t`Unmonitored task`, ...(taskId ? { parameter: taskId } : {}) },
          };
        case "monitor":
          return {
            active: { verb: t`Monitoring task…`, ...(taskId ? { parameter: taskId } : {}) },
            complete: { verb: t`Monitored task`, ...(taskId ? { parameter: taskId } : {}) },
          };
        default:
          return {
            active: { verb: t`Checking task…`, ...(taskId ? { parameter: taskId } : {}) },
            complete: { verb: t`Checked task`, ...(taskId ? { parameter: taskId } : {}) },
          };
      }
    },
    failureVerb: () => t`Couldn't update background task`,
    pathlessTitle: null,
    expand: "renderer",
  },
  unknown: {
    Icon: Wrench,
    phrases: (tool) => {
      const name = humanizeToolName(tool.toolName);
      return tenses(name, name);
    },
    failureVerb: () => t`Couldn't finish that step`,
    pathlessTitle: null,
    expand: "none",
  },
};

function documentTenses(
  tool: ToolView,
  activeVerb: string,
  completeVerb: string,
): ToolActivityVocabulary {
  const file = documentTarget(toolInputObject(tool));
  if (!file) return tenses(`${activeVerb}…`, completeVerb);
  const name = documentDisplayName(file);
  return {
    active: { verb: activeVerb, parameter: ongoing(name) },
    complete: { verb: completeVerb, parameter: name },
  };
}

export function isWholeDocumentCopy(tool: ToolView): boolean {
  const input = toolInputObject(tool);
  return (
    (tool.toolName === "write" && stringInput(input, "command") === "copy") ||
    (tool.toolName === "move" && input.copy === true)
  );
}

function copyTenses(tool: ToolView): ToolActivityVocabulary {
  const input = toolInputObject(tool);
  const from = sourcePath(input);
  const wholeDocument = isWholeDocumentCopy(tool);
  const destination = wholeDocument
    ? movedTo(tool)
    : (settledDocumentPath(tool) ?? documentTarget(input));
  if (!from) return documentTenses(tool, t`Copying`, t`Copied`);
  const source = documentDisplayName(from);
  const active = wholeDocument ? t`Copying ${source} to` : t`Copying from ${source} into`;
  const complete = wholeDocument ? t`Copied ${source} to` : t`Copied from ${source} into`;
  if (!destination) return tenses(`${active}…`, complete);
  const name = documentDisplayName(destination);
  return {
    active: { verb: active, parameter: ongoing(name) },
    complete: { verb: complete, parameter: name },
  };
}

function restoreTenses(tool: ToolView): ToolActivityVocabulary {
  const file = movedTo(tool) ?? sourcePath(toolInputObject(tool));
  if (!file) return tenses(t`Restoring…`, t`Restored`);
  const name = documentDisplayName(file);
  return {
    active: { verb: t`Restoring`, parameter: ongoing(name) },
    complete: { verb: t`Restored`, parameter: name },
  };
}

export function settledDocumentPath(tool: ToolView): string | undefined {
  const command = toolCommand(tool);
  if (
    tool.status !== "complete" ||
    (command !== "undo" &&
      command !== "move" &&
      command !== "restore" &&
      command !== "create" &&
      command !== "edit" &&
      command !== "copy")
  )
    return undefined;
  const result = tool.result;
  if (result === null || typeof result !== "object" || Array.isArray(result)) return undefined;
  return typeof result.path === "string" && result.path.length > 0 ? result.path : undefined;
}

export function movedTo(tool: ToolView): string | undefined {
  const input = toolInputObject(tool);
  const asked = documentTarget(input);
  const settled = settledDocumentPath(tool);
  if (settled) return settled;
  const from = sourcePath(input);
  if (!asked || !from || !asked.endsWith("/") || from.endsWith("/")) return asked;
  return `${asked}${from.slice(from.lastIndexOf("/") + 1)}`;
}

function moveTenses(tool: ToolView, names?: OwnerNames): ToolActivityVocabulary {
  const input = toolInputObject(tool);
  const from = sourcePath(input);
  const destination = settledDocumentPath(tool) ?? documentTarget(input);
  if (!from) return documentTenses(tool, t`Moving`, t`Moved`);
  const source = documentDisplayName(from);
  const active = t`Moving ${source} to`;
  const complete = copiedOnly(tool) ? t`Copied ${source} to` : t`Moved ${source} to`;
  if (!destination) return tenses(`${active}…`, complete);
  const { kind, place } = describeModelMove(from, destination, names);
  if (kind === "reorder")
    return tenses(t`Changing the position of ${source}…`, t`Changed the position of ${source}`);
  return {
    active: { verb: active, parameter: ongoing(place) },
    complete: { verb: complete, parameter: place },
  };
}

function copiedOnly(tool: ToolView): boolean {
  const result = tool.result;
  if (!result || typeof result !== "object" || Array.isArray(result)) return false;
  const tree = result.tree;
  if (!tree || typeof tree !== "object" || Array.isArray(tree)) return false;
  const moved = tree.moved;
  const made =
    moved && typeof moved === "object" && !Array.isArray(moved) && typeof moved.made === "number"
      ? moved.made
      : 0;
  return Array.isArray(tree.copied) && tree.copied.length > 0 && made === 0;
}

export function failureOrReturnedVerb(tool: ToolView): string {
  return documentToolReturned(tool) ? t`Not applied to` : descriptorFor(tool).failureVerb();
}

export function descriptorFor(tool: ToolView): CommandDescriptor {
  return commandDescriptor(toolCommand(tool));
}

export function commandDescriptor(command: ToolCommand): CommandDescriptor {
  return COMMAND_DESCRIPTORS[command];
}

export function safeHttpUrl(raw: string): string | null {
  try {
    const parsed = new URL(raw);
    return parsed.protocol === "http:" || parsed.protocol === "https:" ? parsed.href : null;
  } catch {
    return null;
  }
}

export function webUrlHost(raw: string): string {
  try {
    return new URL(raw).hostname.replace(/^www\./, "");
  } catch {
    return truncatePattern(raw);
  }
}

export function webUrlHostAndPath(raw: string): string {
  try {
    const parsed = new URL(raw);
    const host = parsed.hostname.replace(/^www\./, "");
    const path =
      parsed.pathname.length > 1 && parsed.pathname.endsWith("/")
        ? parsed.pathname.slice(0, -1)
        : parsed.pathname;
    if (!path || path === "/") return host;
    return truncatePattern(`${host}${path}`);
  } catch {
    return truncatePattern(raw);
  }
}

function truncateShort(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1).trimEnd()}…`;
}

export function webFetchSelectorLabel(input: Record<string, JsonValue>): string | null {
  const section = stringInput(input, "section");
  if (section) return t`Section: ${truncateShort(section, 28)}`;
  const find = stringInput(input, "find");
  if (find) return t`Find “${truncateShort(find, 24)}”`;
  const range = input.range;
  if (typeof range === "number" && Number.isInteger(range) && range > 0) {
    return t`Block ${range}`;
  }
  if (
    Array.isArray(range) &&
    range.length === 2 &&
    typeof range[0] === "number" &&
    typeof range[1] === "number"
  ) {
    return range[0] === range[1] ? t`Block ${range[0]}` : t`Blocks ${range[0]}–${range[1]}`;
  }
  return null;
}

export function mcpToolLabel(connection: string, tool: string): string {
  const prefix = new RegExp(`^${connection.replace(/[^A-Za-z0-9]/g, "[_-]?")}[_-]+`, "i");
  const bare = tool.replace(prefix, "") || tool;
  return bare.replace(/[_-]+/g, " ").trim();
}

export function humanizeToolName(toolName: string): string {
  const words = toolName.replaceAll("_", " ");
  return words.length > 0 ? words[0].toUpperCase() + words.slice(1) : words;
}

export function toolActivityPhrase(tool: ToolView, names?: OwnerNames): ToolActivityPhrase {
  const descriptor = descriptorFor(tool);
  if (documentToolFailed(tool)) return { verb: failureOrReturnedVerb(tool) };
  const vocabulary = descriptor.phrases(tool, names);
  return tool.status === "complete" ? vocabulary.complete : vocabulary.active;
}

export function toolActivityAnnouncement(phrase: ToolActivityPhrase): string {
  return phrase.parameter ? `${phrase.verb} ${phrase.parameter}` : phrase.verb;
}

export function endedToolActivityLabel(tool: ToolView, names?: OwnerNames): string {
  return toolActivityAnnouncement(descriptorFor(tool).phrases(tool, names).active).replace(
    /…$/,
    "",
  );
}

export function liveToolActivityLabel(
  toolName: string,
  input: unknown,
  argumentsComplete: boolean,
): string {
  const tool: ToolView = {
    toolCallId: null,
    toolName,
    input: (input ?? null) as ToolView["input"],
    result: null,
    status: argumentsComplete ? "complete" : "partial",
    isError: false,
    message: null,
    streamedOutput: null,
    connectionCalls: null,
    metadata: null,
    resultBlockId: null,
    keyBlock: {} as ToolView["keyBlock"],
  };
  return toolActivityAnnouncement(descriptorFor(tool).phrases(tool).active);
}
