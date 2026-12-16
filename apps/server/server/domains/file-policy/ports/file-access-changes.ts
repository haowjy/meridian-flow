import { CLOSED_OWNER_WHYS } from "@meridian/contracts/commands";
import { loroRoomName } from "@meridian/contracts/protocol";
import { z } from "zod";

const appChange = z.union([
  z.object({ workId: z.string(), closed: z.enum(CLOSED_OWNER_WHYS).optional() }),
  z.object({ projectId: z.string(), userId: z.string().optional() }),
  z.object({ documentId: z.string() }),
  z.object({ mountOriginId: z.string(), mountTargetId: z.string() }),
]);

// Thread keys are emitted by threads_notify_file_access in the database baseline.
const fileAccessChange = z.union([
  appChange,
  z.object({ rootThreadId: z.string() }),
  z.object({ draftId: z.string() }),
]);

export type FileAccessChange = z.infer<typeof fileAccessChange>;

export const fileAccessChangeWire = {
  encode: (change: z.infer<typeof appChange>) => JSON.stringify(change),
  decode: (payload: string): FileAccessChange => fileAccessChange.parse(JSON.parse(payload)),
};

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
  publish(change: z.infer<typeof appChange>): Promise<void>;
  subscribe(listener: (change: FileAccessChange) => void): () => void;
}
