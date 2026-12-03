import type { DraftId, DraftOwner } from "@meridian/contracts";
import type { Mount, MountMode } from "@meridian/contracts/address";
import type { AgentPermission } from "@meridian/contracts/agents";
import type { FileAccessDenial } from "@meridian/contracts/protocol";
import type {
  DocumentId,
  FolderId,
  ProjectId,
  ThreadId,
  TreeListId,
  UserId,
  WorkId,
} from "@meridian/contracts/runtime";
import type { ThreadVisibility } from "@meridian/contracts/threads";
import type { AiWriteMode } from "@meridian/contracts/works";
import type { OwnerIds } from "../../../shared/draft-owner.js";
import type { TreeOwner } from "../../tree/index.js";

export type FileAccessLevel = "none" | "read" | "edit";

const LEVEL_RANK: Readonly<Record<FileAccessLevel, number>> = { none: 0, read: 1, edit: 3 };

export function atLeast(level: FileAccessLevel, need: FileAccessLevel): boolean {
  return LEVEL_RANK[level] >= LEVEL_RANK[need];
}

export function lowerLevel(a: FileAccessLevel, b: FileAccessLevel): FileAccessLevel {
  return LEVEL_RANK[a] <= LEVEL_RANK[b] ? a : b;
}

export function higherLevel(a: FileAccessLevel, b: FileAccessLevel): FileAccessLevel {
  return LEVEL_RANK[a] >= LEVEL_RANK[b] ? a : b;
}

export interface AgentLink {
  threadId: ThreadId;
  permission: AgentPermission;
}

export type AgentChain = readonly AgentLink[];

export interface DraftOwnerRef {
  owner: DraftOwner;
  draftId: DraftId;
  handle: string | null;
}

export interface Principal {
  accountId: UserId;
  agent?: {
    projectId: ProjectId;
    chain: AgentChain;
    draftOwner: DraftOwnerRef;
    writeMode: AiWriteMode;
  };
}

export type AiAccess = "auto-apply" | "ask" | "deny";

export interface AiAccessSetting {
  node: FileNode;
  access: AiAccess;
}

export interface SkillFacts {
  load: readonly string[];
  available: readonly { slug: string; modelInvocable: boolean }[];
  invoked: readonly string[];
}

export type FileOwnerRef =
  | { scope: "project"; projectId: ProjectId }
  | { scope: "account"; userId: UserId }
  | { scope: "work"; workId: WorkId }
  | { scope: "lineage"; projectId: ProjectId; rootThreadId: ThreadId }
  | { scope: "chat"; projectId: ProjectId; threadId: ThreadId };

export type FileMount = { kind: Mount["kind"]; mode: MountMode };

export type MountPath = { spaceId: string; alias: string; path: string };

export type FileTarget = (
  | { kind: "document"; documentId: DocumentId }
  | { kind: "draft"; documentId: DocumentId; draftId: DraftId }
  | { kind: "restore"; documentId: DocumentId }
  | { kind: "container"; mount: FileMount; owner: FileOwnerRef }
) & { through?: MountPath };

export type FileNode =
  | { kind: "document"; id: DocumentId }
  | { kind: "folder"; id: FolderId }
  | { kind: "source"; id: TreeListId }
  | { kind: "work"; id: WorkId }
  | { kind: "project"; id: ProjectId }
  | { kind: "account"; id: UserId };

export interface FileWorkFacts {
  id: WorkId;
  handle: string | null;
  isNoWork: boolean;
  archived: boolean;
  deleted: boolean;
}

export type FileThreadOwner = { visibility: ThreadVisibility; createdByUserId: UserId };

export interface FileDraftOwnerFacts {
  projectId?: ProjectId;
  draftId: DraftId;
  owner: DraftOwner | null;
  handle: string | null;
  isNoWork: boolean;
  archived: boolean;
  deleted: boolean;
  purged: boolean;
  frozen: boolean;
  thread?: FileThreadOwner;
}

export interface FileFacts {
  target: FileTarget;
  owner: TreeOwner;
  projectDeleted: boolean;
  ownerWork: FileWorkFacts | null;
  ownerRootThreadId?: ThreadId | null;
  ownerThread?: FileThreadOwner;
  ownerChatThreadId?: ThreadId | null;
  deleted: boolean;
  sourceHidden?: boolean;
  survivingDraft?: boolean;
  mount: FileMount;
  mountNodeId?: DocumentId;
  self: FileNode | null;
  ancestors: readonly FileNode[];
  /**
   * The settings on the file and its folders, source and Work in the *live* tree, nearest first;
   * never a draft's view, or a draft move of a file out of a `deny` folder would escape it.
   * The policy takes the first. Absent until settings are stored.
   */
  aiAccessSettings?: readonly AiAccessSetting[];
  draftOwner?: FileDraftOwnerFacts;
}

export type FileDestination =
  | { kind: "live" }
  | { kind: "draft"; draftId: DraftId; ownerHandle: string | null };

export type { FileAccessDenial };

export interface FileDecision {
  level: FileAccessLevel;
  limitedBy: FileAccessDenial | null;
  destination: FileDestination;
  command: boolean;
}

export type FileNeed = "read" | "edit" | "command";

declare const fileGrantBrand: unique symbol;

export interface FileGrant<N extends FileNeed = FileNeed> {
  readonly [fileGrantBrand]: N extends "edit"
    ? { read: true; edit: true }
    : N extends "command"
      ? { read: true; command: true }
      : { read: true };
  readonly need: FileNeed;
  readonly principal: Principal;
  readonly facts: FileFacts;
  readonly destination: FileDestination;
}

export interface FileAccessDenied {
  readonly denied: true;
  readonly target: FileTarget;
  readonly reason: FileAccessDenial;
  readonly level: FileAccessLevel;
  readonly facts: FileFacts | null;
  readonly destination: FileDestination | null;
}

export function targetDocumentId(target: FileTarget): DocumentId {
  if (target.kind === "container") throw new Error("A container target names no document");
  return target.documentId;
}

export function grantOwnerIds(facts: FileFacts): OwnerIds {
  const workIds: string[] = [];
  const lineageRootIds: string[] = [];
  if (facts.ownerWork && !facts.ownerWork.isNoWork) workIds.push(facts.ownerWork.id);
  const draftOwner = facts.draftOwner;
  if (draftOwner?.owner && !draftOwner.isNoWork) {
    if (draftOwner.owner.kind === "work") workIds.push(draftOwner.owner.workId);
    else lineageRootIds.push(draftOwner.owner.rootThreadId);
  }
  return { workIds, lineageRootIds };
}

export function agentDraftOwner(principal: Principal): DraftOwnerRef {
  const ref = principal.agent?.draftOwner;
  if (!ref) throw new Error("The principal is not an agent");
  return ref;
}

export function ownerNode(owner: TreeOwner): FileNode {
  return owner.kind === "project"
    ? { kind: "project", id: owner.projectId as ProjectId }
    : { kind: "account", id: owner.userId as UserId };
}

export function isFileAccessDenied(value: unknown): value is FileAccessDenied {
  return (
    typeof value === "object" && value !== null && (value as { denied?: unknown }).denied === true
  );
}
