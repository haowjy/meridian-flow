import type { ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { hasSpaceRole, readSpaceRole } from "../../../shared/space-membership.js";
import { canViewChat, canViewDraft, canViewWork } from "../../../shared/space-visibility.js";
import { ownerNode } from "../domain/types.js";
import type { FileGrantsPort } from "../ports/file-grants.js";

export function createSpaceMemberGrants(db: Database): FileGrantsPort {
  return {
    forPerson(accountId) {
      const roles = new Map<ProjectId, ReturnType<typeof readSpaceRole>>();
      const roleFor = (projectId: ProjectId) => {
        let role = roles.get(projectId);
        if (!role) {
          role = readSpaceRole(db, projectId, accountId);
          roles.set(projectId, role);
        }
        return role;
      };
      return async (facts) => {
        if (facts.owner.kind === "account") {
          return facts.owner.userId === accountId
            ? [{ node: ownerNode(facts.owner), level: "edit" }]
            : [];
        }
        const origin = facts.draftOwner?.projectId;
        const [role, originRole] = await Promise.all([
          roleFor(facts.owner.projectId),
          origin ? roleFor(origin) : ("owner" as const),
        ]);
        if (!role || !originRole) return [];
        if (facts.draftOwner && !canViewDraft(originRole)) return [];
        if (facts.ownerWork && !facts.ownerWork.isNoWork && !canViewWork(role)) return [];
        const thread = facts.ownerThread;
        if (thread && !canViewChat({ role, userId: accountId }, thread)) return [];
        const threadIsOthers = thread !== undefined && thread.createdByUserId !== accountId;
        return [
          {
            node: ownerNode(facts.owner),
            level:
              !threadIsOthers && hasSpaceRole(role, "edit") && hasSpaceRole(originRole, "edit")
                ? "edit"
                : "read",
          },
        ];
      };
    },
  };
}
