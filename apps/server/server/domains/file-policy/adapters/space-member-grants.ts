import type { ProjectId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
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
          return accountId === facts.owner.userId
            ? [{ node: ownerNode(facts.owner), level: "edit" }]
            : [];
        }
        const thread = facts.ownerThread;
        const draftThread = facts.draftOwner?.thread;
        const threads = [thread, draftThread].filter(
          (entry) => entry && entry.createdByUserId !== accountId,
        );
        if (threads.some((entry) => entry?.visibility === "private")) return [];
        const role = await roleFor(facts.owner.projectId);
        if (!role) return [];
        return [
          {
            node: ownerNode(facts.owner),
            level: threads.length === 0 && hasSpaceRole(role, "edit") ? "edit" : "read",
          },
        ];
      };
    },
  };
}
