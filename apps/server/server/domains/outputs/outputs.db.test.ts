import { randomUUID } from "node:crypto";
import type { DocumentId, UserId } from "@meridian/contracts";
import {
  type CreateOutputInput,
  PLAY_SESSION_STATE_BYTES,
  videoBundleManifest,
  webGameManifest,
} from "@meridian/contracts/outputs";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import {
  creditTransactions,
  documentSuccessions,
  documents,
  drafts,
  outputTokens,
  projects,
  spaceSnapshotItems,
  threads,
  treeNodes,
  users,
  works,
} from "@meridian/database/schema";
import { LIVE } from "@meridian/project-tree";
import { eq, inArray } from "drizzle-orm";
import { unzipSync } from "fflate";
import { afterAll, beforeEach, describe, expect, it } from "vitest";
import { createGatewayFromEnv } from "../../lib/gateway/create-from-env.js";
import { limitOutputCommentIp, limitOutputCommentToken } from "../../lib/rate-limit.js";
import { useComposedRuntimes } from "../../test-support/composed-runtime.js";
import { deleteDrizzleRows } from "../../test-support/drizzle-reset.js";
import { treeSeeder } from "../../test-support/tree-seed.js";
import { createBillingUsagePolicy, createDrizzleCreditLedger } from "../billing/index.js";
import { writeMarkdown } from "../collab/test-support/bound-writes.js";
import {
  closeDatabase,
  createTestDatabase,
} from "../collab/test-support/collab-postgres-harness.js";
import { createLayeredTokenRateSource } from "../runtime/costing/pricing.js";
import { createModelCall } from "../runtime/index.js";
import { createObjectStorageUrl } from "../storage/index.js";
import { createRoleplayRunner } from "./interactive/roleplay-runner.js";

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
    seed = treeSeeder(db, { documentSync: app.documentSync });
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
    const script = await seed.document(listId, "scripts/one.md", { text: "Frozen script" });
    const storyboard = await seed.document(listId, "storyboards/one.md", {
      text: "Frozen storyboard",
    });
    const notes = await seed.folder(listId, "chapters/.context");
    const note = await seed.document(listId, "chapters/ash-salt.md");
    await seed.document(listId, "chapters/.private.md");
    const followup = (await seed.document(listId, "chapters/two.md")) as DocumentId;
    const predecessor = (await seed.document(listId, "old-two.md")) as DocumentId;
    const trashed = await seed.document(listId, "chapters/deleted.md");
    const hidden = await seed.document(listId, ".mars/private.md");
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
      "---",
      "private: writer metadata",
      "---",
      "",
      "# Frozen draft",
      "",
      "[Next](./two.md#scene)",
      "[Old next](/old-two.md#old)",
      "[Notes](/.mars/private.md)",
      "[Unfiled](/.meridian/unfiled/private.md)",
      "[Spoiler](/spoilers/secret.md)",
      "",
      "the **gate** had been open",
      "",
      "*[the ash-salt line](ash-salt.md)*",
      "",
      `![Map](asset:${asset})`,
      `![Hidden](asset:${privateAsset})`,
    ].join("\n");
    await writeMarkdown(app.documentSync, {
      documentId: chapter,
      markdown,
      origin: { type: "system" },
    });
    const addedComment = await app.comments.add({
      projectId: spaceId,
      userId: actor,
      authorName: "Author",
      documentId: chapter as DocumentId,
      passage: "the gate had been open",
      body: "Pacing note",
    });
    const commentId = addedComment.comment.commentDocumentId;

    await trash([trashed, predecessor]);
    await app.treeLists.submit({
      lists: [{ kind: "project", projectId: spaceId }],
      make: ([{ writer }]) => writer.move(LIVE, "system", note, notes),
    });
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
      const video = await create({
        kind: "video-export",
        slug: "video",
        includeNodeIds: [script, storyboard, asset],
      });
      await expect(app.outputs.bundles.author(video)).rejects.toMatchObject({ statusCode: 404 });
      const videoSnapshot = await app.outputs.author.publish(video);
      const item = (await app.outputs.publication.document("story", chapter)).item;
      expect(item.markdown).toContain("Frozen draft");
      expect(item.markdown).toContain(`../items/${followup}#scene`);
      expect(item.markdown).toContain(`../items/${followup}#old`);
      expect(item.markdown).toContain(`../assets/${asset}`);
      expect(item.markdown).toContain("[Spoiler](#)");
      expect(item.markdown).toContain("\nthe **gate** had been open\n");
      expect(item.markdown).toContain("\n*the ash-salt line*\n");
      expect(item.markdown).not.toContain("private: writer metadata");
      expect(item.markdown).not.toMatch(/\.mars\/|\.meridian\/|spoilers\/|asset:/);
      expect(snapshot.manifest.excludedLinkCount).toBe(4);
      const copied = await app.outputs.publication.item(snapshot.id, asset, "asset");
      expect(copied.storageKey).toBe(`outputs/${snapshot.id}/${asset}`);
      await writeMarkdown(app.documentSync, {
        documentId: chapter,
        markdown: "Live edit",
        origin: { type: "system" },
      });

      await writeMarkdown(app.documentSync, {
        documentId: script,
        markdown: "Live script edit",
        origin: { type: "system" },
      });
      await trash([chapter, asset, script]);
      const purgedIds = [chapter, commentId, asset, script];
      await db
        .update(treeNodes)
        .set({ trashedAt: new Date(0) })
        .where(inArray(treeNodes.id, purgedIds));
      await db
        .update(documents)
        .set({ inNoViewSince: new Date(0) })
        .where(inArray(documents.id, purgedIds));
      expect(await app.documentTrash.purge()).toBe(4);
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

      await expect(app.outputs.bundles.author({ ...video, actor: other })).rejects.toMatchObject({
        statusCode: 404,
      });
      const authorZip = await (await app.outputs.bundles.author(video)).stream.toArray();
      const publicZip = await (await app.outputs.bundles.public("video")).stream.toArray();
      expect(Buffer.concat(authorZip)).toEqual(Buffer.concat(publicZip));
      const contents = unzipSync(Buffer.concat(publicZip));
      const manifest = videoBundleManifest.parse(
        JSON.parse(Buffer.from(contents["manifest.json"]).toString()),
      );
      expect(manifest.snapshot.id).toBe(videoSnapshot.id);
      expect(manifest.scripts.map((file) => file.path)).toEqual(["scripts/one.md"]);
      expect(manifest.storyboards.map((file) => file.path)).toEqual(["storyboards/one.md"]);
      expect(manifest.assets.map((file) => file.path)).toEqual(["chapters/map.png"]);
      expect(Buffer.from(contents["scripts/one.md"]).toString()).toBe("Frozen script\n");
      expect(Buffer.from(contents["storyboards/one.md"]).toString()).toBe("Frozen storyboard\n");
      expect(contents["chapters/map.png"]).toEqual(bytes);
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
    await seed.document(worldList, ".mars/private.md");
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
    const second = await create({ slug: "other", access: "unlisted", includeNodeIds: [itemKey] });
    const { token } = await app.outputs.author.createToken(second, {
      kind: "unlisted",
      label: "Beta group A",
    });
    await app.outputs.author.publish(second);
    const firstPublished = await app.outputs.publication.resolve("story");
    const secondPublished = await app.outputs.publication.resolve(token);
    const post = (options: { body?: string; anchor?: { quote: string }; parentId?: string } = {}) =>
      app.outputs.comments.createPublic(
        token,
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
    expect(root.authorName).toBe("Guest");
    expect(await post({ parentId: root.id })).toMatchObject({ parentId: root.id });
    expect((await app.outputs.comments.update(second, root.id, "resolved")).status).toBe(
      "resolved",
    );
    await app.outputs.author.update(second, { config: { allowComments: false } });
    const disabled = await app.outputs.publication.resolve(token);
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
  it("classifies frozen game files, pins the manifest, and protects the 64 KiB save slot", async () => {
    const home = await seed.document(listId, "app/index.html", {
      filetype: "source",
      text: "<h1>Frozen game</h1>",
    });
    const alternate = await seed.document(listId, "index.html", {
      filetype: "source",
      text: "<h1>Alternate</h1>",
    });
    const js = await seed.document(listId, "app/main.js", { text: "console.log('frozen')" });
    const css = await seed.document(listId, "app/main.css", {
      filetype: "source",
      text: "h1 { color: red; }",
    });
    const scene = await seed.document(listId, "scenes/intro.md");
    const liveKey = `tests/${randomUUID()}/map.png`;
    const stored = await app.objectStore.put(liveKey, new Uint8Array([23]), "image/png");
    if (!stored.ok) throw new Error("Could not seed game asset");
    const asset = await seed.file(listId, "assets/map.png", {
      storageKey: stored.value.storageUrl,
      size: 1,
      mime: "image/png",
    });
    const game = await create({
      kind: "web-game",
      includeNodeIds: [home, alternate, js, css, scene, asset],
    });
    try {
      const first = await app.outputs.author.publish(game);
      const manifest = webGameManifest.parse(await app.outputs.gameManifest("story"));
      expect(manifest.entryItemKey).toBe(home);
      expect(manifest.codeFiles.map((file) => file.itemKey).sort()).toEqual(
        [home, alternate, js, css].sort(),
      );
      expect(manifest.dataDocuments.map((file) => file.itemKey)).toEqual([scene]);
      expect(manifest.assets).toEqual([
        {
          itemKey: asset,
          path: "assets/map.png",
          size: 1,
          mime: "image/png",
          url: `/api/public/outputs/story/assets/${asset}?snapshotId=${first.id}`,
        },
      ]);
      expect((await app.outputs.publication.document("story", js, first.id)).item.markdown).toBe(
        "console.log('frozen')",
      );
      const published = await app.outputs.publication.resolve("story");
      const { session, playerToken } = await app.outputs.sessions.create(published, "web-game");
      expect(playerToken).toBeTruthy();
      expect(session.snapshotId).toBe(first.id);
      expect(session).not.toHaveProperty("playerTokenHash");
      await expect(
        app.outputs.sessions.get(published, "web-game", session.id, {}),
      ).rejects.toMatchObject({ statusCode: 401 });
      await expect(
        app.outputs.sessions.saveGame(published, session.id, { userId: other }, {}),
      ).rejects.toMatchObject({ statusCode: 403 });
      const room = PLAY_SESSION_STATE_BYTES - Buffer.byteLength(JSON.stringify({ text: "" }));
      const state = { text: "é".repeat(Math.floor(room / 2)) + "x".repeat(room % 2) };
      expect(
        (await app.outputs.sessions.saveGame(published, session.id, { token: playerToken }, state))
          .state,
      ).toEqual(state);
      await expect(
        app.outputs.sessions.saveGame(
          published,
          session.id,
          { token: playerToken },
          { text: `${state.text}x` },
        ),
      ).rejects.toMatchObject({ statusCode: 413 });

      await app.outputs.author.update(game, { config: { entryPath: "index.html" } });
      expect((await app.outputs.gameManifest("story")).entryItemKey).toBe(home);
      const second = await app.outputs.author.publish(game);
      expect((await app.outputs.gameManifest("story")).entryItemKey).toBe(alternate);
      await expect(app.outputs.publication.document("story", js, first.id)).rejects.toMatchObject({
        statusCode: 404,
      });
      const latest = await app.outputs.publication.resolve("story");
      expect(latest.snapshot.id).toBe(second.id);
      expect(
        (await app.outputs.sessions.get(latest, "web-game", session.id, { token: playerToken }))
          .state,
      ).toEqual(state);

      const signedIn = await app.outputs.sessions.create(latest, "web-game", actor);
      expect(signedIn).not.toHaveProperty("playerToken");
      await expect(
        app.outputs.sessions.get(latest, "web-game", signedIn.session.id, { token: playerToken }),
      ).rejects.toMatchObject({ statusCode: 403 });
    } finally {
      const objects = await db
        .select({ key: spaceSnapshotItems.storageKey })
        .from(spaceSnapshotItems);
      for (const { key } of objects) if (key) await app.objectStore.delete(key);
      await app.objectStore.delete(liveKey);
    }
  });

  it("runs isolated roleplay turns against original canon and debits the player", async () => {
    const canon = await seed.document(listId, "canon.md", { text: "The FROZEN beacon is gold." });
    const secret = await seed.document(listId, "secret.md", {
      text: "A FROZEN secret outside this release.",
    });
    const output = await create({ kind: "roleplay", includeNodeIds: [canon] });
    const first = await app.outputs.author.publish(output);
    const published = await app.outputs.publication.resolve("story");
    await expect(app.outputs.sessions.create(published, "roleplay")).rejects.toMatchObject({
      statusCode: 401,
    });
    const { session } = await app.outputs.sessions.create(published, "roleplay", other);
    const { session: notMine } = await app.outputs.sessions.create(published, "roleplay", actor);
    await app.outputs.sessions.save(session, {
      ...session.state,
      turns: [
        { role: "user", content: "Start" },
        { role: "assistant", content: "é".repeat(32650) },
      ],
    });
    await expect(
      app.outputs.sessions.get(published, "roleplay", session.id, { userId: actor }),
    ).rejects.toMatchObject({ statusCode: 403 });
    await writeMarkdown(app.documentSync, {
      documentId: canon,
      markdown: "The live beacon is violet.",
      origin: { type: "system" },
    });
    await app.outputs.author.update(output, { includeNodeIds: [canon, secret] });
    await app.outputs.author.publish(output);
    const latest = await app.outputs.publication.resolve("story");

    const mock = await createGatewayFromEnv({ MODEL_PROVIDER: "mock" });
    try {
      mock.mockScript?.enqueue({
        steps: [
          {
            toolCalls: [
              { name: "list_items" },
              { name: "read_item", args: { itemKey: canon } },
              { name: "search_items", args: { query: "frozen" } },
              { name: "read_item", args: { itemKey: secret } },
            ],
          },
          {
            text: JSON.stringify({
              reply: "You find a gold beacon.".padEnd(150, "!"),
              stateDelta: { inventory: ["beacon"] },
            }),
          },
        ],
      });
      // Production mock pricing is zero. Price this fixture to exercise real ledger settlement.
      const writer = { input: 1, output: 1 };
      const rateSource = createLayeredTokenRateSource({
        pinnedRates: [
          {
            provider: "mock",
            model: mock.defaultModel,
            writer,
            writerSource: "priced test fixture",
          },
        ],
      });
      const seen: unknown[] = [];
      const run = createRoleplayRunner(
        db,
        app.outputs.sessions,
        createModelCall({
          gateway: {
            stream(request) {
              for (const message of request.messages)
                if (message.role === "tool")
                  for (const result of message.content)
                    for (const part of result.content)
                      if (part.type === "text") seen.push(JSON.parse(part.text));
              return mock.gateway.stream(request);
            },
          },
          resolveModel: (id) => {
            const model = mock.resolveDispatchModel(id);
            return model && { model, writer };
          },
          credits: createBillingUsagePolicy(createDrizzleCreditLedger(db)),
          rateSource,
          margin: { numerator: 1n, denominator: 1n },
        }),
      );
      await expect(
        run(latest, session.id, undefined, { message: "Look around" }),
      ).rejects.toMatchObject({ statusCode: 401 });
      await expect(
        run(latest, session.id, actor, { message: "Look around" }),
      ).rejects.toMatchObject({ statusCode: 403 });
      const result = await run(latest, session.id, other, { message: "Look around" });
      expect(seen).toEqual([
        { items: [{ itemKey: canon, title: "canon" }], nextAfter: null },
        { itemKey: canon, title: "canon", text: "The FROZEN beacon is gold.\n", nextOffset: null },
        { items: [{ itemKey: canon, title: "canon" }], nextAfter: null },
        { error: "No such frozen document" },
      ]);
      expect(result.turns).toEqual([
        { role: "user", content: "Look around" },
        { role: "assistant", content: "You find a gold beacon.".padEnd(150, "!") },
      ]);
      expect(result.stateDelta).toEqual({ inventory: ["beacon"] });
      expect(
        await app.outputs.sessions.get(latest, "roleplay", session.id, { userId: other }),
      ).toMatchObject({
        snapshotId: first.id,
        state: { inventory: ["beacon"], turns: result.turns },
      });
      expect(
        (await app.outputs.sessions.get(latest, "roleplay", notMine.id, { userId: actor })).state,
      ).toMatchObject({ turns: [] });

      const debits = await db
        .select()
        .from(creditTransactions)
        .where(eq(creditTransactions.transactionType, "consumption"));
      expect(debits).not.toHaveLength(0);
      for (const debit of debits) {
        expect(debit.userId).toBe(other);
        expect(debit.metadata).toMatchObject({ playSessionId: session.id });
        expect(debit.metadata).not.toHaveProperty("threadId");
      }
      expect(await db.select().from(threads)).toEqual([]);
      expect(await db.select().from(works)).toEqual([]);
      expect(await db.select().from(drafts)).toEqual([]);
    } finally {
      await mock.cleanup?.();
    }
  });
});
