import type { DraftId, TreeListId } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import type { CommentViewInput } from "@meridian/contracts/comments";
import type { SpaceRole } from "@meridian/contracts/projects";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import type { DocumentId, ProjectId, UserId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { drafts, works } from "@meridian/database/schema";
import { and, eq, isNotNull, isNull } from "drizzle-orm";
import { createError } from "nitro/h3";
import { currentDrizzleDb } from "../../shared/drizzle-transaction.js";
import { readSpaceRole } from "../../shared/space-membership.js";
import { canViewDraft } from "../../shared/space-visibility.js";
import { isUuid } from "../../shared/uuid.js";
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
  agent?: { principal: Principal; turnId: string; threadId: string; draftId?: DraftId };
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

export function commentScope(deps: { db: Database; tree: TreeReader; files: FileAccess }) {
  async function roleFor(actor: CommentActor): Promise<SpaceRole> {
    const role = await readSpaceRole(deps.db, actor.projectId, actor.userId);
    return role && hasSpaceRole(role, "comment") ? role : notFound();
  }

  async function open(input: CommentActor & CommentViewInput): Promise<Scope> {
    const [role, listId] = await Promise.all([
      roleFor(input),
      listIdOf(deps.db, { kind: "project", projectId: input.projectId }),
    ]);
    if (!listId) return notFound();
    const draftId = input.draftId ?? input.agent?.draftId;
    if (draftId) {
      if (!canViewDraft(role)) return notFound();
      const [found] = await currentDrizzleDb(deps.db)
        .select({ id: drafts.id, handle: works.handle })
        .from(drafts)
        .leftJoin(works, eq(works.id, drafts.workId))
        .where(
          and(
            eq(drafts.projectId, input.projectId),
            isNull(drafts.deletedAt),
            input.agent ? undefined : and(isNotNull(works.id), isNull(works.deletedAt)),
            eq(drafts.id, draftId as DraftId),
          ),
        );
      if (!found) return notFound();
      return {
        actor: input,
        role,
        listId,
        destination: {
          kind: "draft",
          draftId: found.id,
          ownerHandle: input.agent?.principal.agent?.draftOwner?.handle ?? found.handle,
        },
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

  async function readable(scope: Scope, documentIds: readonly DocumentId[]) {
    if (!documentIds.length) return new Set<DocumentId>();
    const principal = scope.actor.agent?.principal ?? { accountId: scope.actor.userId };
    const grants = await deps.files.listAccess(principal, documentIds, {
      destination: scope.destination,
    });
    return new Set(grants.keys());
  }

  return { open, find, check, readable };
}
