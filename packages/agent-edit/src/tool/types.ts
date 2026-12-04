import type { LinkView, ResponseAuthorship } from "@meridian/contracts";
import type { WriteStatus } from "@meridian/contracts/protocol";
import type { Block } from "../codec-types.js";
import type { FrontierLookups, ObservationFrontier } from "../frontier.js";
import type { ShownLink } from "../links/correspondence.js";
import type { SpliceFallback } from "../links/find-splice.js";
import type { LinkShowing } from "../links/shown.js";
import type { DocumentCommandName } from "./command-schema.js";
import type { AgentEditResultCommand, AgentEditResultV1 } from "./model-result.js";

export type {
  UndoOutcome,
  WriteErrorStatus,
  WriteStatus,
} from "@meridian/contracts/protocol";
export type {
  DocumentCommandName,
  ReadCommand,
  WriteCommand,
  WriteCommandName,
} from "./command-schema.js";
export type WriteOutcome = WriteOutcomeBase & { status: WriteStatus };

interface WriteOutcomeBase {
  revision: string | null;
  command: AgentEditResultCommand;
  isError: boolean;
  writeId?: string;
  result: AgentEditResultV1;
  nodes?: readonly Block[];
  text?: string;
  aheadSettlements?: ReadonlyMap<string, string>;
  showing?: LinkShowing;
  frontier?: ObservationFrontier;
}

export interface UnexpectedWriteErrorDetail {
  cause: unknown;
  command: DocumentCommandName;
  documentId?: string;
  threadId: string;
  turnId?: string;
  responseId?: string;
  toolUseId?: string;
}

export interface WriteContext {
  actor?: MutationActor;
  threadId?: string;
  turnId?: string;
  tool_use_id?: string;
  responseIdentity?: ResponseAuthorship;
  uploadsChat?: string;
  /**
   * Host-only reads, never shown to a model: the selected blocks' nodes, or the whole document's
   * text with the frontier it was read at (the base a later whole-document write plans against).
   */
  hostRead?: "nodes" | "text";
  editCopies?: ReadonlyMap<number, readonly Block[]>;
  shownLinks?: (documentId: string) => Promise<readonly ShownLink[]>;
  frontiers?: FrontierLookups;
  linkView?: LinkView;
}

export type MutationActor =
  | { kind: "agent"; turnId: string; threadId: string; responseId?: string }
  | { kind: "human"; userId: string; threadId?: string }
  | { kind: "system"; origin: string };

export interface LinkSpliceFallbackDetail {
  documentId: string;
  reason: SpliceFallback;
}

export interface ObservationFailedDetail {
  documentId: string;
  cause: unknown;
}
