import { randomUUID } from "node:crypto";
import type { DocumentId, UserId } from "@meridian/contracts";
import type { CreateOutputInput } from "@meridian/contracts/outputs";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import {
  documentSuccessions,
  documents,
  outputTokens,
  projects,
  spaceSnapshotItems,
  treeNodes,
  users,
} from "@meridian/database/schema";
import { LIVE } from "@meridian/project-tree";
import { eq, inArray } from "drizzle-orm";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { limitOutputCommentIp, limitOutputCommentToken } from "../../lib/rate-limit.js";
import { useComposedRuntimes } from "../../test-support/composed-runtime.js";
import { deleteDrizzleRows } from "../../test-support/drizzle-reset.js";
import { treeSeeder } from "../../test-support/tree-seed.js";
import { writeMarkdown } from "../collab/test-support/bound-writes.js";
import {
  closeDatabase,
  createTestDatabase,
} from "../collab/test-support/collab-postgres-harness.js";

import { createObjectStorageUrl } from "../storage/index.js";

describe("outputs (postgres)", () => {
  const db = createTestDatabase();
  const runtimes = useComposedRuntimes(() => db);
  const actor = randomUUID() as UserId;
  const other = randomUUID() as UserId;
  const spaceId = randomUUID();
  const worldId = randomUUID();
  const listId = randomUUID();
  const worldList = randomUUID();
  const scope = { spaceId, actor };
  const setup = {
    kind: "serial",
    access: "public",
    title: "Serial",
    slug: "story",
    includeNodeIds: [],
  } satisfies CreateOutputInput;
  let app: Awaited<ReturnType<typeof runtimes.compose>>["app"];
  let seed: ReturnType<typeof treeSeeder>;

  afterAll(() => closeDatabase(db));
  beforeEach(async () => {
    await deleteDrizzleRows(db, [users]);
    await db
      .insert(users)
      .values([conformanceUserValues(actor, "publisher"), conformanceUserValues(other, "world")]);
    await db.insert(projects).values([
      { id: spaceId, userId: actor, treeListId: listId, name: "Serial" },
      { id: worldId, userId: other, treeListId: worldList, name: "World" },
    ]);
    ({ app } = await runtimes.compose());
    seed = treeSeeder(db);
  });

  async function create(input: Partial<CreateOutputInput> = {}) {
    return {
      ...scope,
      outputId: (await app.outputs.author.create(scope, { ...setup, ...input })).id,
    };
  }

  async function trash(ids: string[]) {
    await app.treeLists.submit({
      lists: [{ kind: "project", projectId: spaceId }],
      make: ([{ writer }]) => {
        for (const id of ids) writer.delete(LIVE, "system", id);
      },
    });
  }

  it("freezes tree order, text and copied assets; excluded paths never become reader destinations", async () => {
    const folder = await seed.folder(listId, "chapters");
    const chapter = await seed.document(listId, "chapters/one.md");
    const followup = (await seed.document(listId, "chapters/two.md")) as DocumentId;
    const predecessor = (await seed.document(listId, "old-two.md")) as DocumentId;
    const trashed = await seed.document(listId, "chapters/deleted.md");
    const hidden = await seed.document(listId, ".agents/private.md");
    const unfiled = await seed.document(listId, ".meridian/unfiled/private.md");
    await seed.document(listId, "spoilers/secret.md");
    const liveKey = `tests/${randomUUID()}/map.png`;
    const privateKey = `tests/${randomUUID()}/other.png`;
    const bytes = new Uint8Array([7, 23, 44]);
    const stored = await app.objectStore.put(liveKey, bytes, "image/png");
    if (!stored.ok) throw new Error("Could not seed live asset");
    const asset = await seed.file(listId, "chapters/map.png", {
      storageKey: stored.value.storageUrl,
      size: 3,
      mime: "image/png",
    });
    const privateAsset = await seed.file(listId, "spoilers/secret.png", {
      storageKey: createObjectStorageUrl(privateKey),
      size: 3,
      mime: "image/png",
    });
    const markdown = [
      "# Frozen draft",
      "",
      "[Next](./two.md#scene)",
      "[Old next](/old-two.md#old)",
      "[Notes](/.agents/private.md)",
      "[Unfiled](/.meridian/unfiled/private.md)",
      "[Spoiler](/spoilers/secret.md)",
      `![Map](asset:${asset})`,
      `![Hidden](asset:${privateAsset})`,
    ].join("\n");
    await writeMarkdown(app.documentSync, {
      documentId: chapter,
      markdown,
      origin: { type: "system" },
    });

    await trash([trashed, predecessor]);
    await db
      .insert(documentSuccessions)
      .values({ oldDocumentId: predecessor, newDocumentId: followup });
    const output = await create({ includeNodeIds: [folder, hidden, unfiled, trashed, chapter] });
    try {
      const snapshot = await app.outputs.author.publish(output);
      expect(snapshot.manifest.navTree).toMatchObject([
        {
          title: "chapters",
          children: [{ itemKey: chapter }, { itemKey: followup }, { itemKey: asset }],
        },
      ]);
      expect(snapshot.manifest.documentVersions[chapter]).toBeTruthy();
      const item = (await app.outputs.publication.document("story", chapter)).item;
      expect(item.markdown).toContain("Frozen draft");
      expect(item.markdown).toContain(`../items/${followup}#scene`);
      expect(item.markdown).toContain(`../items/${followup}#old`);
      expect(item.markdown).toContain(`../assets/${asset}`);
      expect(item.markdown).not.toMatch(/\.agents\/|\.meridian\/|spoilers\/|asset:/);
      expect(snapshot.manifest.excludedLinkCount).toBe(4);
      const copied = await app.outputs.publication.item(snapshot.id, asset, "asset");
      expect(copied.storageKey).toBe(`outputs/${snapshot.id}/${asset}`);
      await writeMarkdown(app.documentSync, {
        documentId: chapter,
        markdown: "Live edit",
        origin: { type: "system" },
      });

      await trash([chapter, asset]);
      await db
        .update(treeNodes)
        .set({ trashedAt: new Date(0) })
        .where(inArray(treeNodes.id, [chapter, asset]));
      await db
        .update(documents)
        .set({ inNoViewSince: new Date(0) })
        .where(inArray(documents.id, [chapter, asset]));
      expect(await app.documentTrash.purge()).toBe(2);
      expect(await app.objectStore.get(liveKey)).toMatchObject({
        ok: false,
        error: { code: "not_found" },
      });
      if (!copied.storageKey) throw new Error("Snapshot asset not copied");
      expect(await app.objectStore.get(copied.storageKey)).toMatchObject({
        ok: true,
        value: { bytes, mimeType: "image/png" },
      });
      expect((await app.outputs.publication.document("story", chapter)).item).toEqual(item);
    } finally {
      const objects = await db
        .select({ key: spaceSnapshotItems.storageKey })
        .from(spaceSnapshotItems);
      for (const { key } of objects) if (key) await app.objectStore.delete(key);
      await app.objectStore.delete(liveKey);
    }
  });

  it("refuses inaccessible and detached Worlds, and never follows the World's mounts", async () => {
    const worldChapter = await seed.document(worldList, "canon.md");
    await seed.document(worldList, ".meridian/private.md");
    await seed.document(worldList, ".agents/private.md");
    const nestedId = randomUUID();
    await db.insert(projects).values({ id: nestedId, userId: other, name: "Nested" });
    await app.spaceMounts.attach(
      { spaceId: worldId, userId: other },
      { targetSpaceId: nestedId, mode: "read" },
    );
    const invitation = await app.spaceSharing.createInvite(worldId, other, { role: "read" });
    await app.spaceSharing.acceptInvite(invitation.token, actor);
    const mount = await app.spaceMounts.attach(
      { spaceId, userId: actor },
      {
        targetSpaceId: worldId,
        mode: "read",
        alias: "world",
      },
    );
    if (!mount) throw new Error("Mount not attached");
    const { nodeId } = mount;

    const output = await create({ includeNodeIds: [nodeId] });
    const first = await app.outputs.author.publish(output);
    expect(first.manifest.navTree).toMatchObject([
      { kind: "mount", title: "world", children: [{ kind: "document", itemKey: worldChapter }] },
    ]);
    await app.spaceSharing.removeMember(worldId, other, actor);
    await expect(app.outputs.author.publish(output)).rejects.toMatchObject({ statusCode: 403 });
    await app.spaceMounts.update({ spaceId, userId: actor }, nodeId, { detach: true });
    await expect(app.outputs.author.publish(output)).rejects.toMatchObject({ statusCode: 422 });
    expect((await app.outputs.author.get(output)).publishedSnapshotId).toBe(first.id);
  });

  it("uses public slugs only for public outputs, rejects revoked/expired tokens, and frees revoked slugs", async () => {
    const output = await create({ access: "unlisted" });
    await expect(app.outputs.publication.resolve("story")).rejects.toMatchObject({
      statusCode: 404,
    });
    const { token, summary } = await app.outputs.author.createToken(output, {
      kind: "unlisted",
      label: "Beta",
    });
    expect(summary).not.toHaveProperty("tokenHash");
    await expect(app.outputs.publication.resolve(token)).rejects.toMatchObject({ statusCode: 404 });
    await app.outputs.author.publish(output);
    expect((await app.outputs.publication.resolve(token)).target.id).toBe(output.outputId);
    await expect(app.outputs.publication.resolve("story")).rejects.toMatchObject({
      statusCode: 404,
    });

    const expired = await app.outputs.author.createToken(output, {
      kind: "unlisted",
      label: "Temporary",
    });
    await db
      .update(outputTokens)
      .set({ expiresAt: new Date(0) })
      .where(eq(outputTokens.id, expired.summary.id));
    await expect(app.outputs.publication.resolve(expired.token)).rejects.toMatchObject({
      statusCode: 404,
    });
    await app.outputs.author.revokeToken(output, summary.id);
    await expect(app.outputs.publication.resolve(token)).rejects.toMatchObject({ statusCode: 404 });

    await expect(create()).rejects.toMatchObject({ statusCode: 409 });
    await app.outputs.author.revoke(output);
    const replacement = await create({ title: 'A & B < "C"' });
    const snapshot = await app.outputs.author.publish(replacement);
    expect((await app.outputs.publication.metadata("story")).snapshot.id).toBe(snapshot.id);
    expect(await app.outputs.rss("story", "https://flow.test")).toContain(
      "<title>A &amp; B &lt; &quot;C&quot;</title>",
    );
    await db.update(projects).set({ deletedAt: new Date() }).where(eq(projects.id, spaceId));
    await expect(app.outputs.publication.resolve("story")).rejects.toMatchObject({
      statusCode: 404,
    });
  });

  it("keeps comments on the authorized snapshot and rejects cross-output parents, oversize input and floods", async () => {
    const itemKey = await seed.document(listId, "story.md");
    const output = await create({ includeNodeIds: [itemKey] });
    await app.outputs.author.publish(output);
    const second = await create({ slug: "other", includeNodeIds: [itemKey] });
    await app.outputs.author.publish(second);
    const firstPublished = await app.outputs.publication.resolve("story");
    const secondPublished = await app.outputs.publication.resolve("other");
    const post = (options: { body?: string; anchor?: { quote: string }; parentId?: string } = {}) =>
      app.outputs.comments.createPublic(
        "other",
        secondPublished,
        { itemKey, body: "Reply", anchor: {}, authorName: "Guest", ...options },
        null,
      );
    const comment = await app.outputs.comments.createPublic(
      "story",
      firstPublished,
      { itemKey, anchor: {}, body: "Comment", authorName: "Guest" },
      { userId: actor, name: "Writer" },
    );
    expect(comment.authorName).toBe("Writer");
    expect(comment).not.toHaveProperty("authorUserId");
    await expect(post({ parentId: comment.id })).rejects.toMatchObject({ statusCode: 422 });
    await expect(post({ body: "é".repeat(4097) })).rejects.toMatchObject({ statusCode: 413 });
    await expect(post({ anchor: { quote: "a".repeat(2048) } })).rejects.toMatchObject({
      statusCode: 413,
    });
    const root = await post({ body: "é".repeat(4096) });
    expect(await post({ parentId: root.id })).toMatchObject({ parentId: root.id });
    expect((await app.outputs.comments.update(second, root.id, "resolved")).status).toBe(
      "resolved",
    );
    await app.outputs.author.update(second, { config: { allowComments: false } });
    const disabled = await app.outputs.publication.resolve("other");
    await expect(app.outputs.comments.listPublic(disabled)).rejects.toMatchObject({
      statusCode: 403,
    });
    await expect(post()).rejects.toMatchObject({ statusCode: 403 });

    const address = randomUUID();
    for (let i = 0; i < 30; i++) limitOutputCommentIp("create", address);
    expect(() => limitOutputCommentIp("create", address)).toThrow(
      expect.objectContaining({ statusCode: 429 }),
    );
    const tokenId = randomUUID();
    for (let i = 0; i < 15; i++) limitOutputCommentToken("create", tokenId);
    expect(() => limitOutputCommentToken("create", tokenId)).toThrow(
      expect.objectContaining({ statusCode: 429 }),
    );
  });
});
