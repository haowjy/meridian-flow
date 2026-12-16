import type { ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { draftReach } from "../../../shared/draft-owner.js";
import { hasSpaceRole, readSpaceRole } from "../../../shared/space-membership.js";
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
        const thread = facts.ownerThread;
        const threadIsOthers = thread !== undefined && thread.createdByUserId !== accountId;
        if (threadIsOthers && thread.visibility === "private") return [];
        const audience = facts.draftOwner?.audience;
        const reach = audience ? draftReach(audience, accountId) : "write";
        if (!reach) return [];
        const origin = facts.draftOwner?.projectId;
        const [role, originRole] = await Promise.all([
          roleFor(facts.owner.projectId),
          origin ? roleFor(origin) : ("owner" as const),
        ]);
        if (!role || !originRole) return [];
        return [
          {
            node: ownerNode(facts.owner),
            level:
              !threadIsOthers &&
              reach === "write" &&
              hasSpaceRole(role, "edit") &&
              hasSpaceRole(originRole, "edit")
                ? "edit"
                : "read",
          },
        ];
      };
    },
  };
}
