import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { projects, spaceInvites, spaceMembers, threads, users } from "@meridian/database/schema";
import { eq } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { deleteDrizzleRows } from "../../test-support/drizzle-reset.js";
import {
  closeDatabase,
  createTestDatabase,
} from "../collab/test-support/collab-postgres-harness.js";
import {
  createPgFileAccessChanges,
  fileAccessChangeKey,
  memberAccessKey,
} from "../file-policy/index.js";
import { createNoopEventSink } from "../observability/index.js";
import { createDrizzleSpaceSharing } from "./adapters/drizzle-space-sharing.js";
import { createProjectRepositoryForTest } from "./test-support/project-repository.js";

describe("Space sharing (postgres)", () => {
  const db = createTestDatabase();
  const changes = createPgFileAccessChanges({ db, eventSink: createNoopEventSink() });
  const repository = createProjectRepositoryForTest({ db });
  const sharing = createDrizzleSpaceSharing({ db, projects: repository, changes });
  const owner = crypto.randomUUID();
  const editor = crypto.randomUUID();
  const reader = crypto.randomUUID();
  const spaceId = crypto.randomUUID();

  beforeEach(async () => {
    await deleteDrizzleRows(db, [users]);
    await db
      .insert(users)
      .values([
        conformanceUserValues(owner, "owner"),
        { ...conformanceUserValues(editor, "editor"), email: "editor@example.test" },
        { ...conformanceUserValues(reader, "reader"), email: "reader@example.test" },
      ]);
    await db.insert(projects).values({ id: spaceId, userId: owner, name: "Serial" });
  });
  afterAll(() => closeDatabase(db));

  it("consumes one invite once, binds email case-insensitively, and never lowers a role", async () => {
    const { token, invite } = await sharing.createInvite(spaceId, owner, {
      role: "edit",
      invitedEmail: "Editor@Example.TEST",
    });
    await expect(sharing.acceptInvite(token, reader)).rejects.toMatchObject({
      statusCode: 403,
      message: "This invite was sent to a different email address",
    });
    const outcomes = await Promise.allSettled([
      sharing.acceptInvite(token, editor),
      sharing.acceptInvite(token, editor),
    ]);
    expect(outcomes.filter((result) => result.status === "fulfilled")).toEqual([
      { status: "fulfilled", value: { spaceId, role: "edit" } },
    ]);
    await expect(sharing.acceptInvite(token, reader)).rejects.toMatchObject({ statusCode: 404 });
    const stored = (await db.select().from(spaceInvites).where(eq(spaceInvites.id, invite.id)))[0];
    expect(stored?.acceptedBy).toBe(editor);
    expect(stored?.tokenHash).not.toBe(token);
    expect(await repository.listByUser(editor)).toMatchObject([{ id: spaceId, role: "edit" }]);

    const lower = await sharing.createInvite(spaceId, owner, { role: "read" });
    await expect(sharing.acceptInvite(lower.token, editor)).resolves.toEqual({
      spaceId,
      role: "edit",
    });
    await expect(sharing.listInvites(spaceId, editor)).rejects.toMatchObject({ statusCode: 403 });
    const revoked = await sharing.createInvite(spaceId, owner, { role: "comment" });
    await sharing.revokeInvite(spaceId, owner, revoked.invite.id);
    await expect(sharing.acceptInvite(revoked.token, reader)).rejects.toMatchObject({
      statusCode: 404,
    });
    const expired = await sharing.createInvite(spaceId, owner, {
      role: "comment",
      expiresAt: new Date(0),
    });
    await expect(sharing.acceptInvite(expired.token, reader)).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("shares and unshares a whole lineage, without letting the Space owner force-share it", async () => {
    await db.insert(spaceMembers).values({ spaceId, userId: editor, role: "edit" });
    const root = crypto.randomUUID();
    const fork = crypto.randomUUID();
    await db.insert(threads).values([
      { id: root, projectId: spaceId, createdByUserId: editor, rootThreadId: root, ref: "Chat1" },
      { id: fork, projectId: spaceId, createdByUserId: editor, rootThreadId: root, ref: "Chat2" },
    ]);
    const visibility = async () =>
      (await db.select({ visibility: threads.visibility }).from(threads)).map(
        (row) => row.visibility,
      );

    await expect(sharing.setThreadVisibility(spaceId, owner, fork, "space")).rejects.toMatchObject({
      statusCode: 403,
    });
    expect(await visibility()).toEqual(["private", "private"]);
    await sharing.setThreadVisibility(spaceId, editor, fork, "space");
    expect(await visibility()).toEqual(["space", "space"]);
    await sharing.setThreadVisibility(spaceId, owner, root, "private");
    expect(await visibility()).toEqual(["private", "private"]);
  });

  it("serializes competing transfers, keeps one owner, and publishes a committed per-member downgrade", async () => {
    await db.insert(spaceMembers).values([
      { spaceId, userId: editor, role: "edit" },
      { spaceId, userId: reader, role: "read" },
    ]);
    await expect(sharing.removeMember(spaceId, owner, owner)).rejects.toMatchObject({
      statusCode: 409,
    });
    await expect(sharing.setMemberRole(spaceId, owner, owner, "read")).rejects.toMatchObject({
      statusCode: 409,
    });
    const { unlisten } = await changes.listen();
    let unsubscribe = () => {};
    const notification = new Promise<string>((resolve) => {
      unsubscribe = changes.subscribe((change) => {
        const key = fileAccessChangeKey(change);
        if (key === memberAccessKey(spaceId, owner)) resolve(key);
      });
    });
    try {
      const transfers = await Promise.allSettled([
        sharing.transferOwnership(spaceId, owner, editor),
        sharing.transferOwnership(spaceId, owner, reader),
      ]);
      const transferred = transfers.find((result) => result.status === "fulfilled");
      expect(transfers.filter((result) => result.status === "fulfilled")).toHaveLength(1);
      if (!transferred) throw new Error("Transfer did not commit");
      const successor = transferred.value.userId;
      await notification;
      expect(await repository.findForMember(spaceId, successor)).toMatchObject({
        role: "owner",
        userId: successor,
      });
      expect(await repository.findForMember(spaceId, owner)).toMatchObject({
        role: "edit",
        userId: successor,
      });
      expect(
        (await sharing.listMembers(spaceId, owner)).filter(({ role }) => role === "owner"),
      ).toMatchObject([{ userId: successor }]);
      await sharing.removeMember(spaceId, owner, owner);
      expect(await repository.findForMember(spaceId, owner)).toBeNull();
    } finally {
      unsubscribe();
      await unlisten();
    }
  });
});
