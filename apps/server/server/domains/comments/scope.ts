import type { DraftId, TreeListId, WorkId } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { CommentViewInput } from "@meridian/contracts/comments";
import type { SpaceRole } from "@meridian/contracts/projects";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { drafts, works } from "@meridian/database/schema";
import { and, eq, isNull } from "drizzle-orm";
import { createError } from "nitro/h3";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { readSpaceRole } from "../../shared/space-membership.js";
import { isUuid } from "../../shared/uuid.js";
import type { CollabDomain } from "../collab/index.js";
import {
  type FileAccess,
  type FileDestination,
  type FileTarget,
  isFileAccessDenied,
  type Principal,
} from "../file-policy/index.js";
import { hasSpaceRole } from "../projects/index.js";
import { listIdOf, type TreeReader, type VisibleDocument } from "../tree/index.js";

export type CommentActor = {
  projectId: ProjectId;
  userId: UserId;
  agent?: { principal: Principal; turnId: string; draftId?: DraftId };
};

export type Scope = {
  actor: CommentActor;
  role: SpaceRole;
  listId: TreeListId;
  destination: FileDestination;
};

export function commentRoom(scope: Scope, documentId: DocumentId): DocumentRoom {
  return scope.destination.kind === "draft"
    ? { kind: "fork", draftId: scope.destination.draftId, documentId }
    : { kind: "live", documentId };
}

export function notFound(): never {
  throw createError({ statusCode: 404, message: "Comment or document not found" });
}

export function denied(message = "You do not have permission to make that comment change"): never {
  throw createError({ statusCode: 403, message });
}

export function invalid(message: string): never {
  throw createError({ statusCode: 400, message });
}

export function commentScope(deps: {
  db: Database;
  tree: TreeReader;
  files: FileAccess;
  collab: CollabDomain;
}) {
  async function roleFor(actor: CommentActor): Promise<SpaceRole> {
    const role = await readSpaceRole(deps.db, actor.projectId, actor.userId);
    return role && hasSpaceRole(role, "comment") ? role : notFound();
  }

  async function open(input: CommentActor & CommentViewInput, write = false): Promise<Scope> {
    const [role, listId] = await Promise.all([
      roleFor(input),
      listIdOf(deps.db, { kind: "project", projectId: input.projectId }),
    ]);
    if (!listId) return notFound();
    let draftId = input.agent?.draftId;
    let handle: string | null = input.agent?.principal.agent?.draftOwner.handle ?? null;
    if (input.draftId || input.draftWorkId) {
      const [found] = await currentDrizzleDb(deps.db)
        .select({ id: drafts.id, handle: works.handle, archivedAt: works.archivedAt })
        .from(drafts)
        .innerJoin(works, eq(works.id, drafts.workId))
        .where(
          and(
            eq(works.projectId, input.projectId),
            isNull(works.deletedAt),
            isNull(drafts.deletedAt),
            input.draftWorkId ? eq(works.id, input.draftWorkId as WorkId) : undefined,
            input.draftId ? eq(drafts.id, input.draftId as DraftId) : eq(drafts.isDefault, true),
          ),
        )
        .limit(1);
      if (!found) return notFound();
      if (write && found.archivedAt) return denied("This Work is archived");
      draftId = found.id;
      handle = found.handle;
    }
    if (draftId) {
      if (!hasSpaceRole(role, "edit"))
        return denied("Comment collaborators can only comment on Live documents");
      const draft = await deps.collab.drafts.ownerOf(draftId);
      if (!draft || draft.draft.deletedAt || draft.draft.projectId !== input.projectId)
        return notFound();
      if (write && !draft.owner) return denied("This draft is closed");
      return {
        actor: input,
        role,
        listId,
        destination: { kind: "draft", draftId, ownerHandle: handle },
      };
    }
    return {
      actor: input,
      role,
      listId,
      destination: { kind: "live" },
    };
  }

  async function find(
    scope: Scope,
    target: string,
    byPath = !isUuid(target),
  ): Promise<VisibleDocument | null> {
    if (!byPath) {
      const match = await deps.tree.findById(scope.destination, target as DocumentId);
      return match.kind === "found" && match.document.listId === scope.listId
        ? match.document
        : null;
    }
    const address = parseToolAddress(target);
    if (address?.mount.kind !== "space") return null;
    const match = await deps.tree.resolveDocumentAddress(scope.destination, {
      listId: scope.listId,
      path: address.path,
    });
    return match.kind === "found" && match.node.kind === "document" ? match.node.document : null;
  }

  async function check(scope: Scope, documentId: DocumentId, write: boolean, restore = false) {
    const principal = scope.actor.agent?.principal ?? { accountId: scope.actor.userId };
    const target: FileTarget = { kind: restore ? "restore" : "document", documentId };
    if (write && scope.destination.kind === "draft") {
      const { closed } = await deps.files.destinationAvailability(target, scope.destination);
      if (closed) return denied("This draft is closed");
    }
    // A comment collaborator has read authority over the file; only this service can change marks.
    if (!write || (!scope.actor.agent && !hasSpaceRole(scope.role, "edit"))) {
      return !isFileAccessDenied(
        await deps.files.authorizeAt(principal, target, scope.destination, "read"),
      );
    }
    const grant = await deps.files.authorizeAt(principal, target, scope.destination, "edit");
    if (isFileAccessDenied(grant)) return false;
    return (await deps.files.confirmEdit([grant])).length === 0;
  }

  return { open, find, check };
}
