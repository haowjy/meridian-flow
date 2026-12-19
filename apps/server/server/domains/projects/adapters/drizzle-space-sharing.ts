import { createHash, randomBytes } from "node:crypto";
import type {
  SpaceInviteSummary,
  SpaceMemberSummary,
  SpaceRole,
} from "@meridian/contracts/projects";
import type { ProjectId, ThreadId, UserId } from "@meridian/contracts/runtime";
import type { ThreadVisibility } from "@meridian/contracts/threads";
import type { Database } from "@meridian/database";
import { projects, spaceInvites, spaceMembers, threads, users } from "@meridian/database/schema";
import { and, eq, inArray, isNull, or, sql } from "drizzle-orm";
import { createError } from "nitro/h3";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../../shared/drizzle-transaction.js";
import { hasSpaceRole } from "../../../shared/space-membership.js";
import type { ProjectHintPort } from "../../context/index.js";
import type { FileAccessChanges } from "../../file-policy/index.js";
import type { ProjectRepository } from "../ports/project-repository.js";
import { requireSpaceRole } from "../project-access.js";

type InviteRole = Exclude<SpaceRole, "owner">;
const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

function inviteSummary(row: typeof spaceInvites.$inferSelect): SpaceInviteSummary {
  const { tokenHash: _, createdAt, expiresAt, revokedAt, acceptedAt, ...invite } = row;
  return {
    ...invite,
    createdAt: createdAt.toISOString(),
    expiresAt: expiresAt?.toISOString() ?? null,
    revokedAt: revokedAt?.toISOString() ?? null,
    acceptedAt: acceptedAt?.toISOString() ?? null,
  };
}

function unavailable(resource: string): never {
  throw createError({ statusCode: 404, message: `${resource} not found` });
}

export function createDrizzleSpaceSharing(deps: {
  db: Database;
  projects: Pick<ProjectRepository, "findForMember">;
  changes: Pick<FileAccessChanges, "publish">;
  hints: Pick<ProjectHintPort, "publishSpacesHint">;
}) {
  const { db, changes, hints } = deps;
  const tx = () => currentDrizzleDb(db);
  const memberWhere = (spaceId: ProjectId, userId: UserId) =>
    and(eq(spaceMembers.spaceId, spaceId), eq(spaceMembers.userId, userId));

  async function memberUserIds(spaceId: ProjectId): Promise<UserId[]> {
    const rows = await tx()
      .select({ userId: spaceMembers.userId })
      .from(spaceMembers)
      .where(eq(spaceMembers.spaceId, spaceId));
    return rows.map((row) => row.userId);
  }

  function write<T>(spaceId: ProjectId, label: string, op: () => Promise<T>) {
    return runInDrizzleTransaction(db, { label, writeKeys: { projects: [spaceId] } }, op);
  }

  async function memberRole(spaceId: ProjectId, userId: UserId) {
    const [row] = await tx()
      .select({ role: spaceMembers.role })
      .from(spaceMembers)
      .where(memberWhere(spaceId, userId));
    return row?.role ?? unavailable("Space member");
  }

  function setRole(spaceId: ProjectId, userId: UserId, role: SpaceRole) {
    return tx()
      .update(spaceMembers)
      .set({ role, updatedAt: new Date() })
      .where(memberWhere(spaceId, userId));
  }

  return {
    async listMembers(spaceId: ProjectId, actor: UserId): Promise<SpaceMemberSummary[]> {
      await requireSpaceRole(deps, spaceId, actor, "read");
      const rows = await tx()
        .select({ member: spaceMembers, email: users.email })
        .from(spaceMembers)
        .innerJoin(users, eq(users.id, spaceMembers.userId))
        .where(eq(spaceMembers.spaceId, spaceId))
        .orderBy(spaceMembers.createdAt, spaceMembers.userId);
      return rows.map(({ member, email }) => ({
        ...member,
        email,
        createdAt: member.createdAt.toISOString(),
        updatedAt: member.updatedAt.toISOString(),
      }));
    },
    setMemberRole(spaceId: ProjectId, actor: UserId, userId: UserId, role: InviteRole) {
      return write(spaceId, "space.member.role", async () => {
        await requireSpaceRole(deps, spaceId, actor, "owner");
        const current = await memberRole(spaceId, userId);
        if (current === "owner")
          throw createError({
            statusCode: 409,
            message: "Transfer ownership before changing the owner's role",
          });
        if (current !== role) {
          await setRole(spaceId, userId, role);
          hints.publishSpacesHint(spaceId, await memberUserIds(spaceId));
        }
        if (!hasSpaceRole(role, current)) await changes.publish({ projectId: spaceId, userId });
        return { userId, role };
      });
    },
    removeMember(spaceId: ProjectId, actor: UserId, userId: UserId) {
      return write(spaceId, "space.member.remove", async () => {
        await requireSpaceRole(deps, spaceId, actor, actor === userId ? "read" : "owner");
        if ((await memberRole(spaceId, userId)) === "owner")
          throw createError({
            statusCode: 409,
            message: "Transfer ownership before leaving this Space",
          });
        await tx().delete(spaceMembers).where(memberWhere(spaceId, userId));
        await changes.publish({ projectId: spaceId, userId });
        hints.publishSpacesHint(spaceId, [...(await memberUserIds(spaceId)), userId]);
      });
    },
    transferOwnership(spaceId: ProjectId, actor: UserId, userId: UserId) {
      return write(spaceId, "space.transfer", async () => {
        await requireSpaceRole(deps, spaceId, actor, "owner");
        await memberRole(spaceId, userId);
        if (actor !== userId) {
          await setRole(spaceId, actor, "edit");
          await setRole(spaceId, userId, "owner");
          await tx()
            .update(projects)
            .set({ userId, updatedAt: new Date() })
            .where(eq(projects.id, spaceId));
          await changes.publish({ projectId: spaceId, userId: actor });
          await changes.publish({ projectId: spaceId, userId });
          hints.publishSpacesHint(spaceId, await memberUserIds(spaceId));
        }
        return { userId, role: "owner" as const };
      });
    },
    async listInvites(spaceId: ProjectId, actor: UserId) {
      await requireSpaceRole(deps, spaceId, actor, "owner");
      return (
        await tx()
          .select()
          .from(spaceInvites)
          .where(eq(spaceInvites.spaceId, spaceId))
          .orderBy(spaceInvites.createdAt, spaceInvites.id)
      ).map(inviteSummary);
    },
    createInvite(
      spaceId: ProjectId,
      actor: UserId,
      input: {
        role: InviteRole;
        invitedEmail?: string | null;
        expiresAt?: Date | null;
      },
    ) {
      return write(spaceId, "space.invite.create", async () => {
        const space = await requireSpaceRole(deps, spaceId, actor, "owner");
        if (space.isPersonal)
          throw createError({ statusCode: 409, message: "Personal Space cannot be shared" });
        const token = randomBytes(32).toString("base64url");
        const [invite] = await tx()
          .insert(spaceInvites)
          .values({
            ...input,
            spaceId,
            createdBy: actor,
            tokenHash: tokenHash(token),
          })
          .returning();
        return { invite: inviteSummary(invite), token };
      });
    },
    revokeInvite(spaceId: ProjectId, actor: UserId, id: string) {
      return write(spaceId, "space.invite.revoke", async () => {
        await requireSpaceRole(deps, spaceId, actor, "owner");
        const [row] = await tx()
          .update(spaceInvites)
          .set({ revokedAt: sql`coalesce(${spaceInvites.revokedAt}, now())` })
          .where(and(eq(spaceInvites.id, id), eq(spaceInvites.spaceId, spaceId)))
          .returning({ id: spaceInvites.id });
        if (!row) unavailable("Space invite");
      });
    },
    async acceptInvite(token: string, userId: UserId) {
      const hash = tokenHash(token);
      const [target] = await tx()
        .select({ spaceId: spaceInvites.spaceId })
        .from(spaceInvites)
        .innerJoin(projects, eq(projects.id, spaceInvites.spaceId))
        .where(and(eq(spaceInvites.tokenHash, hash), isNull(projects.deletedAt)));
      if (!target) unavailable("Space invite");
      const { spaceId } = target;
      return write(spaceId, "space.invite.accept", async () => {
        const activeInvite = and(
          eq(spaceInvites.tokenHash, hash),
          isNull(spaceInvites.acceptedAt),
          isNull(spaceInvites.revokedAt),
          or(isNull(spaceInvites.expiresAt), sql`${spaceInvites.expiresAt} > now()`),
          sql`exists (select 1 from ${projects} where ${projects.id} = ${spaceId} and ${projects.deletedAt} is null and not ${projects.isPersonal})`,
        );
        const acceptorEmail = sql`(select lower(${users.email}) from ${users} where ${users.id} = ${userId})`;
        const [invite] = await tx()
          .update(spaceInvites)
          .set({ acceptedBy: userId, acceptedAt: sql`now()` })
          .where(
            and(
              activeInvite,
              or(
                isNull(spaceInvites.invitedEmail),
                sql`lower(${spaceInvites.invitedEmail}) = ${acceptorEmail}`,
              ),
            ),
          )
          .returning();
        if (!invite) {
          const [wrongEmail] = await tx()
            .select({ id: spaceInvites.id })
            .from(spaceInvites)
            .where(and(activeInvite, sql`lower(${spaceInvites.invitedEmail}) <> ${acceptorEmail}`));
          if (wrongEmail)
            throw createError({
              statusCode: 403,
              message: "This invite was sent to a different email address",
            });
          unavailable("Space invite");
        }
        const lowerRoles = (["read", "comment", "edit"] as const).filter(
          (role) => !hasSpaceRole(role, invite.role),
        );
        await tx()
          .insert(spaceMembers)
          .values({ spaceId, userId, role: invite.role, invitedBy: invite.createdBy })
          .onConflictDoUpdate({
            target: [spaceMembers.spaceId, spaceMembers.userId],
            set: { role: invite.role, updatedAt: new Date() },
            setWhere: inArray(spaceMembers.role, lowerRoles),
          });
        hints.publishSpacesHint(spaceId, await memberUserIds(spaceId));
        return { spaceId, role: await memberRole(spaceId, userId) };
      });
    },
    setThreadVisibility(
      spaceId: ProjectId,
      actor: UserId,
      threadId: ThreadId,
      visibility: ThreadVisibility,
    ) {
      return write(spaceId, "thread.visibility", async () => {
        const { role } = await requireSpaceRole(deps, spaceId, actor, "read");
        const where = and(
          eq(threads.id, threadId),
          eq(threads.projectId, spaceId),
          isNull(threads.deletedAt),
          role === "owner" ? undefined : eq(threads.createdByUserId, actor),
        );
        const [thread] = await tx()
          .select({
            rootThreadId: threads.rootThreadId,
            createdByUserId: threads.createdByUserId,
            visibility: threads.visibility,
          })
          .from(threads)
          .where(where);
        if (!thread) unavailable("Thread");
        if (thread.createdByUserId !== actor) {
          if (visibility === "space")
            throw createError({ statusCode: 403, message: "Only the chat creator can share it" });
          if (thread.visibility !== "space") unavailable("Thread");
        }
        if (thread.visibility === visibility) return { threadId, visibility, changed: false };
        const rootThreadId = thread.rootThreadId ?? threadId;
        await tx()
          .update(threads)
          .set({ visibility })
          .where(
            and(
              eq(threads.projectId, spaceId),
              or(eq(threads.id, rootThreadId), eq(threads.rootThreadId, rootThreadId)),
            ),
          );
        return { threadId, visibility, changed: true };
      });
    },
  };
}
