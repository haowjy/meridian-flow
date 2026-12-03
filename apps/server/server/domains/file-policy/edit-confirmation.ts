import { type EditConfirmation, runWithEditConfirmation } from "../../shared/edit-confirmation.js";

import {
  type FileAccessDenied,
  type FileFacts,
  type FileGrant,
  type FileTarget,
  isFileAccessDenied,
} from "./domain/types.js";
import type { FileAccess } from "./file-access.js";

export class FileEditRefusedError extends Error {
  constructor(readonly refused: readonly FileAccessDenied[]) {
    super(`File edit refused: ${refused.map((denial) => denial.reason).join(", ")}`);
    this.name = "FileEditRefusedError";
  }
}

export async function runWithEditGrants<T>(
  access: Pick<FileAccess, "authorize" | "confirmEdit">,
  grants: readonly FileGrant<"edit" | "command">[],
  operation: () => Promise<T>,
): Promise<{ ok: true; value: T } | { ok: false; refusal: FileEditRefusedError }> {
  let refusal: FileEditRefusedError | undefined;
  const confirmation: EditConfirmation = {
    async confirm() {
      const refused = await access.confirmEdit(grants);
      if (refused.length === 0) return;
      refusal = new FileEditRefusedError(refused);
      throw refusal;
    },
    covers: (documentIds) => grantsCover(access, grants, documentIds),
  };
  try {
    const value = await runWithEditConfirmation(confirmation, operation);
    return refusal ? { ok: false, refusal } : { ok: true, value };
  } catch (cause) {
    if (refusal) return { ok: false, refusal };
    throw cause;
  }
}

async function grantsCover(
  access: Pick<FileAccess, "authorize">,
  grants: readonly FileGrant<"edit" | "command">[],
  documentIds: readonly string[],
): Promise<boolean> {
  const named = new Set<string>();
  const containers: Array<FileFacts & { target: Extract<FileTarget, { kind: "container" }> }> = [];
  for (const { facts } of grants) {
    const { target } = facts;
    if (target.kind === "container") containers.push({ ...facts, target });
    else named.add(target.documentId);
  }
  const [grant] = grants;
  for (const documentId of documentIds) {
    if (named.has(documentId)) continue;
    if (!grant || containers.length === 0) return false;
    let covered = false;
    for (const container of containers) {
      const found = await access.authorize(
        grant.principal,
        {
          kind: "document",
          documentId: documentId as never,
          ...(container.target.through ? { through: container.target.through } : {}),
        },
        "read",
      );
      if (
        !isFileAccessDenied(found) &&
        (container.target.through
          ? container.mountNodeId === found.facts.mountNodeId &&
            container.owner.kind === "project" &&
            found.facts.owner.kind === "project" &&
            container.owner.projectId === found.facts.owner.projectId
          : holds(container.target, found.facts))
      ) {
        covered = true;
        break;
      }
    }
    if (!covered) return false;
  }
  return true;
}

function holds(container: Extract<FileTarget, { kind: "container" }>, facts: FileFacts): boolean {
  if (container.mount.kind !== facts.mount.kind) return false;
  const inProject = (projectId: string) =>
    facts.owner.kind === "project" && facts.owner.projectId === projectId;
  switch (container.owner.scope) {
    case "lineage":
      return (
        inProject(container.owner.projectId) &&
        facts.ownerRootThreadId === container.owner.rootThreadId
      );
    case "chat":
      return (
        inProject(container.owner.projectId) && facts.ownerChatThreadId === container.owner.threadId
      );
    case "project":
      return (
        facts.ownerWork === null &&
        !facts.ownerRootThreadId &&
        !facts.ownerChatThreadId &&
        inProject(container.owner.projectId)
      );
    case "account":
      return facts.owner.kind === "account" && facts.owner.userId === container.owner.userId;
    case "work":
      return facts.ownerWork?.id === container.owner.workId;
  }
}
