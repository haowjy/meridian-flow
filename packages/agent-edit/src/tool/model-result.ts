import type { ReturnedWhy } from "@meridian/contracts/commands";
import type {
  DocumentRemovalRecord,
  PermissionDeniedReason,
  WriteStatus,
} from "@meridian/contracts/protocol";
import { commandName, type DocumentCommandName } from "./command-schema.js";

export const AGENT_EDIT_RESULT_SCHEMA = "meridian.agent-edit.v1" as const;

export type AgentEditResultCommand = DocumentCommandName | "unknown";

export interface AgentEditBlockItem {
  /** View label, stored under the v1 field name. Never use it as block identity. */
  hash: string;
  blockId?: string;
  body: string;
  gapLine?: string;
  section?: string;
  number?: number;
}

export type AgentEditBlockGroup =
  | {
      extent: "full";
      relation: "document" | "changed" | "context";
      items: AgentEditBlockItem[];
    }
  | {
      extent: "prefix";
      relation: "context" | "copied";
      items: AgentEditBlockItem[];
    };

export interface AgentEditConcurrentGroup {
  author: string;
  changed?: string[];
  removed?: string[];
  overwritten?: string[];
}

export interface AgentEditConcurrentListing {
  groups: AgentEditConcurrentGroup[];
}

export interface AgentEditCopy {
  from: string;
  blocks?: number;
}

export interface AgentEditReadTruncation {
  first: number;
  last: number;
  next: number;
  end: number;
  tokenLimit: number;
}

export interface AgentEditModelPayload {
  path?: string;
  destination?: "live" | "draft";
  draftWork?: string;
  message?: string;
  notice?: string;
  owner?: string;
  returned?: { why: ReturnedWhy; kept?: true; removal?: DocumentRemovalRecord };
  reason?: PermissionDeniedReason;
  write?: {
    id?: string;
    deletedHashes?: string[];
    replacements?: number;
    editCount?: number;
    removedCount?: number;
    shifts?: Array<{ first: number; last?: number; by: number }>;
    newAheadLinks?: string[];
  };
  copied?: AgentEditCopy[] | AgentEditCopy;
  tree?: AgentEditTreeFacts;
  file?: {
    documentId: string;
    uri: string;
    name: string;
    mediaType: string;
    sizeBytes: number;
    pageCount?: number;
    given: "media" | "text" | "description";
  };
  originalFile?: {
    filename: string;
    mimeType: string;
    sizeBytes: number;
    url: string;
  };
  read?: {
    format: "full" | "outline" | "edits" | "changes";
    documentBlocks?: number;
    version?: "draft" | "live";
    draftWork?: string;
    truncated?: AgentEditReadTruncation;
  };
  blocks?: AgentEditBlockGroup[];
  concurrent?: AgentEditConcurrentListing;
  created?: true;
  documentEmpty?: boolean;
  unchanged?: boolean;
}

export interface AgentEditTreeFacts {
  moved?: { made: number; of: number };
  notMoved?: string[];
  copied?: Array<{ from: string; to: string }>;
  deleted?: number;
  restored?: number;
  kept?: string;
  placedAtEnd?: string;
  already?: "deleted" | "at_destination" | "live";
  leftOut?: Array<{ path: string; why: "would_loop" | "purged" }>;
  firstDrafted?: true;
  concurrent?: Array<{ author: string; lines: string[] }>;
}

interface AgentEditResultBase extends AgentEditModelPayload {
  documentView?: string;
  schema: typeof AGENT_EDIT_RESULT_SCHEMA;
  command: AgentEditResultCommand;
}

export type AgentEditResultV1 = AgentEditResultBase & { status: WriteStatus };

type ModelResultInput = {
  documentView?: string;
  command: AgentEditResultCommand;
  payload?: AgentEditModelPayload;
  status: WriteStatus;
};

export function modelResult(input: ModelResultInput): AgentEditResultV1 {
  return {
    ...input.payload,
    schema: AGENT_EDIT_RESULT_SCHEMA,
    ...(input.documentView === undefined ? {} : { documentView: input.documentView }),
    command: input.command,
    status: input.status,
  };
}

type AgentEditResultEnvelope = Record<string, unknown> & {
  schema: typeof AGENT_EDIT_RESULT_SCHEMA;
  command: AgentEditResultCommand;
  status: WriteStatus;
};

export function isAgentEditResultEnvelope(input: unknown): input is AgentEditResultEnvelope {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return false;
  const result = input as Record<string, unknown>;
  return (
    result.schema === AGENT_EDIT_RESULT_SCHEMA &&
    (result.command === "unknown" ||
      result.command === "read" ||
      commandName(result) !== undefined) &&
    isWriteStatus(result.status)
  );
}

function isWriteStatus(status: unknown): status is WriteStatus {
  switch (status) {
    case "success":
    case "returned":
    case "not_found":
    case "ambiguous_match":
    case "invalid_write":
    case "document_not_found":
    case "partial_failure":
    case "work_archived":
    case "binary_file":
    case "internal_error":
    case "reversed":
    case "cant_undo_applied":
    case "cant_undo_discarded":
    case "cant_undo_changed":
    case "purged":
    case "insufficient_undo":
    case "nothing_to_revert":
    case "reconciled":
    case "partial":
    case "nothing_to_undo":
    case "expired":
      return true;
    default:
      return false;
  }
}
