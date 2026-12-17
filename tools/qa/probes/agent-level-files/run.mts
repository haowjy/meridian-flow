import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { resolve } from "node:path";
import type { CommandId, UserId } from "@meridian/contracts";
import {
  type AgentsLevel,
  type RevertPackageRequest,
  revertPackageResponseSchema,
  undoAgentPackageResponseSchema,
} from "@meridian/contracts/agents";
import { createDb } from "@meridian/database";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { runMigrations } from "@meridian/database/migration-runner";
import { projects, users } from "@meridian/database/schema";
import { createAgentLevelFiles } from "../../../../apps/server/server/domains/context/index.js";
import { createNoopEventSink } from "../../../../apps/server/server/domains/observability/index.js";
import type {
  ApplyFilesInput,
  PackageAction,
} from "../../../../apps/server/server/domains/packages/index.js";
import {
  type TreeList,
  writeKeysForLists,
} from "../../../../apps/server/server/domains/tree/index.js";
import {
  type AppServices,
  createProductionApp,
} from "../../../../apps/server/server/lib/compose.js";
import { runInDrizzleTransaction } from "../../../../apps/server/server/shared/drizzle-transaction.js";
import {
  packageMarkdownCodec,
  serializePackageMarkdown,
} from "../../../../apps/server/server/shared/package-markdown.js";
import { setTestHook } from "../../../../apps/server/server/shared/test-hooks.js";
import { agentFixture } from "../../../../apps/server/server/test-support/agent-fixture.js";
import { insertWorks } from "../../../../apps/server/server/test-support/work-rows.js";
import { LIVE, userActor } from "../../../../packages/project-tree/src/index.ts";
import {
  dropDatabaseForUrl,
  ensureDatabaseForUrl,
  isCiRunnerPostgres,
} from "../../../dev/lib/dev-db.ts";
import { LOCAL_DEV_POSTGRES_PORT, resolveCurrentRepoRoot } from "../../../dev/lib/dev-env.ts";

const url = new URL(
  process.env.DATABASE_URL && isCiRunnerPostgres(process.env.DATABASE_URL)
    ? process.env.DATABASE_URL
    : `postgresql://postgres:postgres@127.0.0.1:${LOCAL_DEV_POSTGRES_PORT}/postgres`,
);
url.pathname = `/level_files_probe_${process.pid}`;

const userId = randomUUID();
const projectId = randomUUID();
const actor = userActor(userId);
const folder = "packages/probe/";
const canonical = (text: string) =>
  serializePackageMarkdown(packageMarkdownCodec.parse(text).blocks);
const bulk = Array.from({ length: 160 }, (_, i) => `${folder}file-${i}.TXT`);
type Changes = ApplyFilesInput["files"];
const creates = (paths: readonly string[]) =>
  Object.fromEntries(paths.map((path) => [path, { target: path }]));

function expectOutcomes(
  receipt: Record<string, { outcome: string }>,
  expected: Record<string, string>,
) {
  assert.deepEqual(
    Object.fromEntries(Object.entries(receipt).map(([path, entry]) => [path, entry.outcome])),
    expected,
  );
}

await ensureDatabaseForUrl(url.href);
const db = createDb(url.href, { max: 8 });
try {
  await runMigrations({
    databaseUrl: url.href,
    migrationsDirectory: resolve(resolveCurrentRepoRoot(), "packages/database/src/migrations"),
  });
  const { app } = await createProductionApp({
    db,
    eventSink: createNoopEventSink(),
    environment: { FLOW_OPENAI_API_KEY: "sk-unused" },
  });
  try {
    await db.insert(users).values(conformanceUserValues(userId, "level-files-probe"));
    await db.insert(projects).values({ id: projectId, userId, name: "Level files probe" });
    await checkLevel(app, "user");
    await checkLevel(app, "project");
  } finally {
    await app.shutdown();
  }
} finally {
  await db.close();
  await dropDatabaseForUrl(url.href, []);
}

async function checkLevel(app: AppServices, level: AgentsLevel) {
  const list: TreeList =
    level === "project" ? { kind: "project", projectId } : { kind: "account", userId };
  const scope = { level, userId, ...(level === "project" ? { projectId } : {}) };
  const files = createAgentLevelFiles({
    db,
    documentSync: app.documentSync,
    treeLists: app.treeLists,
  });
  const txn = <T,>(run: () => Promise<T>) =>
    runInDrizzleTransaction(
      db,
      { label: "probe.level_files", writeKeys: writeKeysForLists([list]) },
      run,
    );
  const prepare = (changes: Changes, pruneFolders?: string[]) =>
    files.prepareFiles({ ...scope, files: changes, pruneFolders });
  const apply = async (changes: Changes, pruneFolders?: string[]) =>
    txn((await prepare(changes, pruneFolders)).applyFiles);
  const tree = () =>
    app.treeLists.read({ lists: [list], view: ([{ writer }]) => writer.view(LIVE) });
  const read = () => files.read(scope);
  const trash = (id: string) =>
    app.treeLists.submit({ lists: [list], make: ([{ writer }]) => writer.delete(LIVE, actor, id) });

  const initial = await apply(creates(bulk));
  expectOutcomes(initial, Object.fromEntries(bulk.map((path) => [path, "created"])));
  const firstRead = await read();
  assert.deepEqual(firstRead.files, Object.fromEntries(bulk.map((path) => [path, path])));
  assert.deepEqual(firstRead.problems, {});
  assert.deepEqual(new Set(firstRead.directories), new Set(["packages", "packages/probe"]));
  console.log(`${level}: 160 files in one call${level === "user" ? " before opening Home" : ""}`);

  const replacements = bulk.slice(0, 20);
  const changed = await apply(
    Object.fromEntries(
      replacements.map((path) => [path, { base: path, target: `updated ${path}` }]),
    ),
  );
  expectOutcomes(changed, Object.fromEntries(replacements.map((path) => [path, "merged"])));
  const afterReplace = await read();
  for (const path of replacements) {
    assert.equal(afterReplace.files[path], `updated ${path}`);
    assert.equal(changed[path].documentId, initial[path].documentId);
  }
  const unchanged = await apply({
    [bulk[0]]: { base: `updated ${bulk[0]}`, target: `updated ${bulk[0]}` },
  });
  expectOutcomes(unchanged, { [bulk[0]]: "unchanged" });

  const removals = bulk.slice(20, 25);
  const edited = bulk[0];
  const removed = await apply(
    Object.fromEntries([...removals, edited].map((path) => [path, { base: path }])),
  );
  expectOutcomes(removed, {
    ...Object.fromEntries(removals.map((path) => [path, "deleted"])),
    [edited]: "kept",
  });
  const afterDelete = await tree();
  for (const path of removals)
    assert.equal(afterDelete.nodes.get(initial[path].documentId as string)?.trashed, true);
  assert.equal(afterDelete.nodes.get(initial[edited].documentId as string)?.trashed, false);

  const nested = `${folder}nested/`;
  const prose = `${folder}prose.md`;
  const binary = `${folder}binary.pdf`;
  const folderId = (await tree()).nodes.get(initial[edited].documentId as string)?.parent;
  assert.ok(folderId);
  await app.treeLists.submit({
    lists: [list],
    make: ([{ writer }]) => {
      writer.create(LIVE, actor, { kind: "folder", parent: folderId, name: "nested" });
      writer.create(LIVE, actor, {
        kind: "document",
        parent: folderId,
        name: "prose.md",
        filetype: "markdown",
      });
      writer.create(LIVE, actor, {
        kind: "file",
        parent: folderId,
        name: "binary.pdf",
        blob: { storageKey: "probe", mime: "application/pdf", size: 1 },
      });
    },
  });
  const blocked = await apply({
    [edited]: { target: "do not overwrite" },
    [removals[0]]: { base: removals[0], target: "do not resurrect" },
    [nested.slice(0, -1)]: { target: "do not replace a folder" },
    [prose]: {
      base: "",
      target: "# Readable\n\n[Support](nested/help.md) and ![Reference](nested/banner.png)\n",
    },
    [binary]: { base: "" },
    [`${edited}/child.txt`]: { target: "do not create through a document" },
  });
  expectOutcomes(blocked, {
    [edited]: "kept",
    [removals[0]]: "kept",
    [nested.slice(0, -1)]: "skipped",
    [prose]: "merged",
    [binary]: "skipped",
    [`${edited}/child.txt`]: "skipped",
  });

  const race = [`${nested}race/a.txt`, `${nested}race/b.txt`];
  const extra = `${nested}race/c.txt`;
  const [first, second, partial] = await Promise.all([
    prepare(creates(race)),
    prepare(creates(race)),
    prepare(creates([...race, extra])),
  ]);
  const simultaneous = await Promise.all([txn(first.applyFiles), txn(second.applyFiles)]);
  simultaneous.sort((a, b) => a[race[0]].outcome.localeCompare(b[race[0]].outcome));
  expectOutcomes(simultaneous[0], Object.fromEntries(race.map((path) => [path, "created"])));
  expectOutcomes(simultaneous[1], Object.fromEntries(race.map((path) => [path, "kept"])));
  expectOutcomes(await txn(partial.applyFiles), {
    [race[0]]: "kept",
    [race[1]]: "kept",
    [extra]: "created",
  });
  const resurrect = bulk[25];
  const unbound = await prepare({ [resurrect]: { target: "do not create in the transaction" } });
  await trash(initial[resurrect].documentId as string);
  expectOutcomes(await txn(unbound.applyFiles), { [resurrect]: "kept" });
  const afterRace = await read();
  assert.deepEqual(
    Object.keys(afterRace.files)
      .filter((path) => path.startsWith(nested))
      .sort(),
    [...race, extra],
  );
  assert.equal(afterRace.files[edited], `updated ${edited}`);
  for (const path of [...removals, resurrect]) assert.equal(afterRace.files[path], undefined);
  assert.equal(afterRace.problems[prose], undefined);
  assert.equal(afterRace.files[prose], blocked[prose].text);
  assert.match(afterRace.files[prose], /\[Support\]\(nested\/help.md\)/);
  assert.match(afterRace.files[prose], /!\[Reference\]\(nested\/banner.png\)/);
  assert.equal((await tree()).nodes.get(blocked[prose].documentId as string)?.filetype, "markdown");
  assert.match(afterRace.problems[binary], /stored file/);
  console.log(
    `${level}: replacement, unchanged, Trash, kept edits/missing/unbound, obstructions, two prepared creates with no twins`,
  );

  if (level === "project") {
    const draftId = "levelprobe01";
    const draft = { draft: draftId };
    await insertWorks(db, {
      id: randomUUID(),
      projectId,
      createdByUserId: userId,
      name: "Drafting",
      handle: "w1",
      draftId,
    });
    const path = `${folder}live-only.txt`;
    const draftDoc = randomUUID();
    await app.treeLists.submit({
      lists: [list],
      make: ([{ writer }]) => {
        writer.create(draft, actor, {
          kind: "document",
          node: draftDoc,
          parent: folderId,
          name: "live-only.txt",
          filetype: "source",
        });
      },
    });
    const live = await apply({ [path]: { target: "live content" } });
    expectOutcomes(live, { [path]: "created" });
    assert.equal((await read()).files[path], "live content");
    expectOutcomes(await apply({ [path]: { base: "live content" } }), { [path]: "deleted" });
    assert.equal((await read()).files[path], undefined);
    const draftTree = await app.treeLists.read({
      lists: [list],
      view: ([{ writer }]) => writer.view(draft),
    });
    assert.equal(draftTree.nodes.get(draftDoc)?.trashed, false);
    console.log("project: new file and Trash are live even with a draft-only namesake");
  }

  const undoFolder = "packages/undo-probe/";
  const fixture = Object.fromEntries(
    Object.entries(agentFixture().files).map(([path, text]) => [
      undoFolder + path,
      path.endsWith(".md") ? canonical(text) : text,
    ]),
  );
  const undoFiles = await apply(
    Object.fromEntries(Object.entries(fixture).map(([path, text]) => [path, { target: text }])),
  );
  const accountId = userId as UserId;
  const save = async () => {
    const commandId = randomUUID() as CommandId;
    const body = { ...scope, folder: undoFolder };
    const action = await app.agentCommands<
      PackageAction<Awaited<ReturnType<AppServices["packageWorkspace"]["savePackage"]>>["response"]>
    >({ accountId, commandId, scope: body, kind: "agent_save", body }, (write) =>
      write(() => app.packageWorkspace.savePackage(userId, body)),
    );
    const [saved] = action.response.outcomes;
    assert.equal(saved.outcome, "saved", JSON.stringify(saved.findings));
    return commandId;
  };
  const submitUndo = async ({
    commandId,
    originalCommandId,
  }: {
    commandId: string;
    originalCommandId: string;
  }) => {
    assert.deepEqual(await app.agentCommandHistory.scope(accountId, originalCommandId), {
      level,
      ...(level === "project" ? { projectId } : {}),
    });
    return undoAgentPackageResponseSchema.parse(
      await app.agentCommands(
        {
          accountId,
          commandId: commandId as CommandId,
          scope,
          kind: "agent_undo",
          body: { originalCommandId },
        },
        (write) => write(() => app.agentCommandHistory.undo(accountId, originalCommandId)),
      ),
    );
  };
  await save();
  const undoPaths = [
    `${undoFolder}agents/fixture-writer.md`,
    `${undoFolder}agents/fixture-reviewer.md`,
  ];
  await apply(
    Object.fromEntries(
      undoPaths.map((path) => [
        path,
        { base: fixture[path], target: `${fixture[path]}\nAdded after first Save.\n` },
      ]),
    ),
  );
  const saveId = await save();
  await trash(undoFiles[undoPaths[0]].documentId as string);
  const undone = await submitUndo({ commandId: randomUUID(), originalCommandId: saveId });
  assert.deepEqual(undone, { changed: 1, kept: 0 });
  const afterUndo = await read();
  assert.equal(afterUndo.files[undoPaths[0]], undefined);
  assert.equal(
    afterUndo.files[undoPaths[1]],
    `${fixture[undoPaths[1]]}\nAdded after first Save.\n`,
  );
  assert.equal(
    await app.packageWorkspace.savedFile(userId, { ...scope, path: undoPaths[1] }),
    fixture[undoPaths[1]],
  );
  console.log(`${level}: Save Undo moves publication back and leaves Live unchanged`);

  const [missing, modified] = undoPaths;
  const extraPath = `${undoFolder}scratch.txt`;
  const edit = canonical(`${fixture[modified]}\nWriter edit.\n`);
  const typing = canonical(`${fixture[modified]}\nConcurrent typing.\n`);
  const extraFile = await apply({
    [modified]: { base: afterUndo.files[modified], target: edit },
    [extraPath]: { target: "Keep this on Undo" },
  });
  const command = { commandId: randomUUID(), ...scope, folder: undoFolder, to: "saved" as const };
  const submitRevert = async ({ commandId, ...body }: RevertPackageRequest) => {
    const result = await app.agentCommands<
      PackageAction<ReturnType<typeof revertPackageResponseSchema.parse>>
    >(
      { accountId, commandId: commandId as CommandId, scope: body, kind: "agent_revert", body },
      async (write) => {
        const apply = await app.packageWorkspace.prepareRevert(accountId, body);
        return write(apply);
      },
    );
    return {
      ...revertPackageResponseSchema.parse(result.response),
      undoable: Boolean(result.inverse),
    };
  };
  const binaryResult = await submitRevert({
    ...command,
    folder,
    paths: [binary],
    commandId: randomUUID(),
  });
  assert.deepEqual(binaryResult, {
    undoable: false,
    reverted: [{ path: binary, change: "added", outcome: "kept" }],
  });
  assert.match((await read()).problems[binary], /stored file/);
  const revert = () => submitRevert(command);
  const clear = setTestHook("command.beforeClaim", async () => {
    await apply({ [modified]: { base: edit, target: typing } });
  });
  let reverted: Awaited<ReturnType<typeof revert>>;
  try {
    reverted = await revert();
  } finally {
    clear();
  }
  assert.deepEqual(reverted, {
    undoable: true,
    reverted: [
      { path: modified, change: "changed", outcome: "kept" },
      { path: missing, change: "deleted", outcome: "reverted" },
      { path: extraPath, change: "added", outcome: "reverted" },
    ],
  });
  const afterRevert = await read();
  assert.equal(afterRevert.files[modified], typing);
  assert.equal(afterRevert.files[missing], fixture[missing]);
  assert.equal(afterRevert.files[extraPath], undefined);
  const recreatedId = afterRevert.documentIds?.get(missing);
  assert.notEqual(recreatedId, undoFiles[missing].documentId);
  const deletedId = (await tree()).trash.find(
    ({ node }) => node === extraFile[extraPath].documentId,
  )?.id;
  assert.ok(deletedId);
  assert.deepEqual(await revert(), reverted);
  const undo = { commandId: randomUUID(), originalCommandId: command.commandId };
  const undoRevert = () => submitUndo(undo);
  const restored = await undoRevert();
  assert.deepEqual(restored, { changed: 2, kept: 0 });
  assert.deepEqual(await undoRevert(), restored);
  assert.deepEqual(await submitUndo({ ...undo, commandId: randomUUID() }), { changed: 0, kept: 0 });
  const afterUndoRevert = await read();
  assert.equal(afterUndoRevert.files[missing], undefined);
  assert.equal(afterUndoRevert.files[modified], typing);
  assert.equal(afterUndoRevert.files[extraPath], "Keep this on Undo");
  assert.equal(afterUndoRevert.documentIds?.get(extraPath), extraFile[extraPath].documentId);
  const afterUndoTree = await tree();
  assert.ok(!afterUndoTree.trash.some(({ id }) => id === deletedId));
  assert.ok(afterUndoTree.trash.some(({ node }) => node === undoFiles[missing].documentId));
  assert.ok(afterUndoTree.trash.some(({ node }) => node === recreatedId));
  // A second, scoped press changes text; its inverse restores exactly the text it replaced.
  const textCommand = { ...command, commandId: randomUUID(), paths: [modified] };
  assert.deepEqual(await submitRevert(textCommand), {
    undoable: true,
    reverted: [{ path: modified, change: "changed", outcome: "reverted" }],
  });
  assert.equal((await read()).files[modified], fixture[modified]);
  assert.deepEqual(
    await submitUndo({
      ...undo,
      originalCommandId: textCommand.commandId,
      commandId: randomUUID(),
    }),
    { changed: 1, kept: 0 },
  );
  assert.equal((await read()).files[modified], typing);
  console.log(
    `${level}: Discard merges around concurrent typing, replays, and Undo restores exact Trash and text`,
  );

  // The two edits share a YAML node; the body edit also arrives after the base was read.
  const linkedPath = "packages/linked/agents/probe.md";
  const supportPath = "packages/linked/agents/support.md";
  const linked = canonical(
    `---\nname: Probe # keep\ndescription: Base\n---\n\n[Support](support.md) ![Reference](frame.png)\n`,
  );
  const createdLinks = await apply({
    [linkedPath]: { target: linked },
    [supportPath]: { target: "# Support\n" },
  });
  const linkedId = createdLinks[linkedPath].documentId;
  assert.ok(linkedId);
  assert.equal((await read()).files[linkedPath], linked);
  const names = linked.replace("name: Probe", "name: Writer");
  const independent = linked
    .replace("description: Base", "description: New")
    .replace("[Support]", "[Read support]");
  await apply({ [linkedPath]: { base: linked, target: names } });
  const merged = (await apply({ [linkedPath]: { base: linked, target: independent } }))[linkedPath];
  const both = independent.replace("name: Probe", "name: Writer");
  assert.equal(merged.documentId, linkedId);
  assert.equal(merged.clashes, 0);
  assert.equal(merged.before, names);
  assert.equal(merged.text, both);
  const clash = (
    await apply({
      [linkedPath]: { base: linked, target: linked.replace("name: Probe", "name: Incoming") },
    })
  )[linkedPath];
  assert.ok(clash.clashes > 0);
  assert.equal(clash.text, both);
  console.log(
    `${level}: bound relative links and image spelling survive an independent YAML/body merge; a same-field clash keeps Live`,
  );

  const retired = "packages/retired";
  const kept = "packages/kept";
  const retiredPaths = [`${retired}/import.toml`, `${retired}/nested/upstream.txt`];
  const keptPath = `${kept}/import.toml`;
  const writerPath = `${kept}/nested/writer.txt`;
  await apply(creates([...retiredPaths, keptPath, writerPath]));
  await apply(
    Object.fromEntries([...retiredPaths, keptPath].map((path) => [path, { base: path }])),
    [retired, kept],
  );
  const pruned = await read();
  assert.ok(!pruned.directories.some((dir) => dir === retired || dir.startsWith(`${retired}/`)));
  assert.equal(pruned.files[writerPath], writerPath);
  assert.ok(pruned.directories.includes(kept));
  console.log(
    `${level}: retiring an empty import folder leaves no placeholder for later imports; writer files keep their folders`,
  );

  const timing = Array.from(
    { length: 164 },
    (_, i) => `packages/timing/skills/skill-${i}/SKILL.md`,
  );
  // Keep the measured level at 164 live text files; cover folder round trips, not just many siblings.
  const live = (await read()).files;
  await apply(Object.fromEntries(Object.entries(live).map(([path, base]) => [path, { base }])));
  await apply(creates(timing));
  for (let i = 0; i < 8; i++) {
    const begin = performance.now();
    const result = await read();
    const elapsed = performance.now() - begin;
    assert.deepEqual(
      result.files,
      Object.fromEntries(timing.map((path) => [path, canonical(path)])),
    );
    console.log(
      `${level}: read 164 files: ${elapsed.toFixed(1)} ms (${i === 0 ? "cold texts" : "warm"})`,
    );
  }
}
