import type { CommandDriver, CommandRecord } from "@meridian/command-driver";
import type { Settlement, StoredResult } from "@meridian/contracts/commands";
import {
  apiProjectContextCopyPath,
  type CopyContextEntriesRequest,
} from "@meridian/contracts/protocol";
import type { ProjectId } from "@meridian/contracts/runtime";
import type { CommandDomain } from "@/client/commands/driver-context";
import type {
  DocumentSessionRegistryPort,
  RoomAcknowledgement,
} from "@/core/editor/document-session-registry";

export const COPY_KIND = "copy";

export type CopyBody = {
  projectId: string;
  parentId: string;
  rootId: string;
  names: readonly string[];
  rooms: readonly RoomAcknowledgement[];
  request: Omit<CopyContextEntriesRequest, "operationId">;
};

export function copyLeftOut(record: CommandRecord): Settlement[] {
  const result = record.outcome?.result as StoredResult | undefined;
  return (result?.settled ?? []).filter(
    (one) => (one.rule === "returned" && !one.kept) || one.rule === "left_out",
  );
}

export function copyDomain(registry: DocumentSessionRegistryPort): CommandDomain {
  let bound: CommandDriver | null = null;
  return {
    kinds: {
      [COPY_KIND]: {
        version: 1,
        migrate: (body) => body as CopyBody,
        request({ body }) {
          const { projectId, request } = body as CopyBody;
          return { method: "POST", path: apiProjectContextCopyPath(projectId), body: request };
        },
        ready({ body }, signal) {
          const { projectId, rooms } = body as CopyBody;
          return registry.whenSentAcknowledged(projectId as ProjectId, rooms, signal);
        },
        onSettled(record) {
          if (record.state === "done" && copyLeftOut(record).length === 0)
            void bound?.observe(({ id }) => id === record.id);
        },
      },
    },
    bind(driver) {
      bound = driver;
      return () => {
        if (bound === driver) bound = null;
      };
    },
  };
}
