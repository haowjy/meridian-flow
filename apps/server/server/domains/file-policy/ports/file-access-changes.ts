import type { ClosedOwnerWhy } from "@meridian/contracts/commands";
import { loroRoomName } from "@meridian/contracts/protocol";
import type { WorkId } from "@meridian/contracts/runtime";

export type FileAccessChange =
  | { workId: WorkId; closed?: ClosedOwnerWhy }
  | { rootThreadId: string; closed?: ClosedOwnerWhy }
  | { draftId: string; closed?: ClosedOwnerWhy }
  | { projectId: string; userId?: string }
  | { documentId: string }
  | { mountOriginId: string; mountTargetId: string };

export function fileAccessChangeKey(change: FileAccessChange): string {
  if ("workId" in change) return ownerAccessKey({ workId: change.workId });
  if ("projectId" in change)
    return change.userId
      ? memberAccessKey(change.projectId, change.userId)
      : projectAccessKey(change.projectId);
  if ("mountOriginId" in change) return mountAccessKey(change.mountOriginId, change.mountTargetId);
  if ("documentId" in change) return documentAccessKey(change.documentId);
  if ("draftId" in change) return draftAccessKey(change.draftId);
  return ownerAccessKey({ rootThreadId: change.rootThreadId });
}

export function ownerAccessKey(owner: { workId: string } | { rootThreadId: string }): string {
  return "workId" in owner ? `work:${owner.workId}` : `lineage:${owner.rootThreadId}`;
}

/** A No Work draft's rooms: who reaches the draft follows every root chat naming it. */
export function draftAccessKey(draftId: string): string {
  return `draft:${draftId}`;
}

export function projectAccessKey(projectId: string): string {
  return loroRoomName({ kind: "tree", list: { kind: "project", projectId } });
}

export function mountAccessKey(origin: string, target: string): string {
  return `mount:${origin}:${target}`;
}

export function memberAccessKey(projectId: string, userId: string): string {
  return `space-member:${projectId}:${userId}`;
}

export function documentAccessKey(documentId: string): string {
  return `document:${documentId}`;
}

export interface FileAccessChanges {
  /**
   * Inside a transaction, every instance hears it only once that commits;
   * a rolled-back change is never heard.
   */
  publish(change: FileAccessChange): Promise<void>;
  subscribe(listener: (change: FileAccessChange) => void): () => void;
}
