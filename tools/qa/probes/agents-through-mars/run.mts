import assert from "node:assert/strict";
import { resolve } from "node:path";
import { newDraftId } from "@meridian/contracts";
import { projectToolPolicy, shownFindings } from "@meridian/contracts/agents";
import { createDb } from "@meridian/database";
import { conformanceUserValues } from "@meridian/database/__test-support__/db-fixtures";
import { runMigrations } from "@meridian/database/migration-runner";
import * as schema from "@meridian/database/schema";
import postgres from "postgres";
import { createDrizzleAgentRevisionStore } from "../../../../apps/server/server/domains/packages/adapters/drizzle-agent-revision-store.ts";
import { resolveAgentConfiguration } from "../../../../apps/server/server/domains/packages/domain/agent-configuration.ts";
import { compilePackage } from "../../../../apps/server/server/domains/packages/domain/compile-package.ts";
import { GRAMMAR_VERSION } from "../../../../apps/server/server/domains/packages/domain/mars.ts";
import {
  createBoundAgentCatalog,
  createPackageLevels,
  createPackageWorkspace,
} from "../../../../apps/server/server/domains/packages/index.js";
import { agentFixture } from "../../../../apps/server/server/test-support/agent-fixture.ts";
import { createInMemoryLevelFiles } from "../../../../apps/server/server/test-support/in-memory-level-files.ts";
import {
  dropDatabaseForUrl,
  ensureDatabaseForUrl,
  isCiRunnerPostgres,
} from "../../../dev/lib/dev-db.ts";
import { LOCAL_DEV_POSTGRES_PORT, resolveCurrentRepoRoot } from "../../../dev/lib/dev-env.ts";

const USER = "00000000-0000-4000-8000-000000000a71";
const PROJECT = "00000000-0000-4000-8000-000000000a72";
const THREAD = "00000000-0000-4000-8000-000000000a73";
const MANIFEST = '[package]\nname = "probe"\nversion = "0.1.0"\nschema = 1\n';
const OLD_READER = "mars-0.0.0+flow-0";

const agent = (name: string, frontmatter = "") =>
  `---\nname: ${name}\n${frontmatter}---\n\nYou are ${name}.\n`;
const skill = (slug: string, frontmatter = "") =>
  `---\nname: ${slug}\ndescription: A skill.\n${frontmatter}---\n\n${slug} body.\n`;

async function scratchDatabase() {
  const server = new URL(
    process.env.DATABASE_URL && isCiRunnerPostgres(process.env.DATABASE_URL)
      ? process.env.DATABASE_URL
      : `postgresql://postgres:postgres@127.0.0.1:${LOCAL_DEV_POSTGRES_PORT}/postgres`,
  );
  server.pathname = `/amars_probe_${process.pid}_${Date.now().toString(36)}`;
  const url = server.href;
  await ensureDatabaseForUrl(url);
  try {
    await runMigrations({
      databaseUrl: url,
      migrationsDirectory: resolve(resolveCurrentRepoRoot(), "packages/database/src/migrations"),
    });
  } catch (error) {
    await dropDatabaseForUrl(url, []);
    throw error;
  }
  return { url, drop: () => dropDatabaseForUrl(url, []) };
}

const scratch = await scratchDatabase();
const db = createDb(scratch.url, { max: 4 });
const raw = postgres(scratch.url, { max: 1 });
const store = createDrizzleAgentRevisionStore(db);
const levels = createInMemoryLevelFiles();
const packageLevels = createPackageLevels({ store, levelFiles: levels });
const models = {
  offeredModels: [],
  modelFor: (name?: string) => name ?? "fixture-model",
  modelUnavailable: () => [],
};
const catalog = createBoundAgentCatalog({ ...models, store, levels: packageLevels });
const workspace = createPackageWorkspace({
  models,
  modelsForUser: async () => models,
  store,
  levels: packageLevels,
  levelFiles: levels,
});

const failures: string[] = [];
const check = async (name: string, run: () => Promise<void>) => {
  try {
    await run();
    console.log(`ok   ${name}`);
  } catch (error) {
    failures.push(name);
    console.log(`FAIL ${name}\n     ${error instanceof Error ? error.message : String(error)}`);
  }
};

let cases = 0;
function publish(files: Record<string, string>) {
  const name = `case-${++cases}`;
  for (const [path, text] of Object.entries(files))
    levels.write("user", `packages/${name}/${path}`, text);
  return name;
}
const savePackage = async (folder: string) => {
  const {
    response: {
      outcomes: [outcome],
    },
  } = await workspace.savePackage(USER, { level: "user", folder });
  assert.ok(outcome, "nothing to save");
  return outcome;
};
const publishSaved = async (files: Record<string, string>) => {
  const name = publish(files);
  const outcome = await savePackage(`packages/${name}/`);
  assert.equal(outcome.outcome, "saved", JSON.stringify(outcome.findings));
  return name;
};
const listed = async (slug: string) => {
  const page = await catalog.list(USER, {});
  const item = page.agents.find((entry) => entry.slug === slug);
  assert.ok(item, `${slug} is not listed`);
  return item;
};
const resolved = async (slug: string) => {
  const item = await listed(slug);
  assert.ok(item.selection, `${slug} has no selection`);
  const result = await catalog.resolvePrimary(USER, item.selection);
  assert.equal(
    result.ok,
    true,
    `${slug} did not resolve: ${JSON.stringify(item.unavailableReasons)}`,
  );
  if (!result.ok) throw new Error("unreachable");
  return result.configuration;
};

try {
  await db.insert(schema.users).values(conformanceUserValues(USER, "probe-owner"));
  await db.insert(schema.projects).values({ id: PROJECT, userId: USER, name: "P" });
  const threadDraft = newDraftId();
  await db.insert(schema.drafts).values({ id: threadDraft, projectId: PROJECT, createdBy: USER });
  await db.insert(schema.threads).values({
    draftId: threadDraft,
    rootThreadId: THREAD,
    id: THREAD,
    projectId: PROJECT,
    createdByUserId: USER,
  });

  await check("The saved fixture's writer and read-only reviewer can bind", async () => {
    await publishSaved(agentFixture().files);
    for (const [slug, level] of [
      ["fixture-reviewer", "user"],
      ["fixture-writer", "user"],
    ] as const) {
      const item = await listed(slug);
      assert.equal(item.level, level);
      assert.ok(item.selection, `${slug} has no selection`);
      const row = await store.readCatalogRevision(item.selection.definitionRevisionId);
      assert.ok(row?.definition, `${slug} has no definition`);
      assert.deepEqual(shownFindings(row.diagnostics), [], `${slug} has diagnostics`);
      assert.ok(await store.readRevision(row.id));
    }
    assert.equal((await resolved("fixture-reviewer")).permission, "read");
    const writer = await resolved("fixture-writer");
    assert.deepEqual(
      writer.namedTargets.map((target) => target.name),
      ["fixture-reviewer"],
    );
    const revision = await store.readRevision(writer.namedTargets[0].definitionRevisionId);
    assert.ok(revision, "the named reviewer is not readable");
    const configuration = resolveAgentConfiguration({
      revision,
      names: writer.agents,
      model: "fixture-model",
    });
    assert.equal(configuration.permission, "read");
  });

  type Unavailable = { name: string; files: (slug: string) => Record<string, string> };
  const alone =
    (content: (slug: string) => string): Unavailable["files"] =>
    (slug) => ({
      "mars.toml": MANIFEST,
      [`agents/${slug}.md`]: content(slug),
    });
  const fm = (frontmatter: string) => alone(() => `---\nname: A\n${frontmatter}---\n\nBody.\n`);
  const saveCases: Unavailable[] = [
    { name: "unparseable YAML", files: alone(() => "---\nname: [x\n---\n") },
    { name: "duplicate key", files: alone(() => "---\nname: A\nname: A\n---\n") },
    { name: "anchor", files: fm("description: &a A\n") },
    { name: "retired key permission (Mars warning)", files: fm("permission: read\n") },
    {
      name: "retired key disallowed-tools (Mars warning)",
      files: fm("disallowed-tools: [write]\n"),
    },
    { name: "removed value effort adaptive", files: fm("effort: adaptive\n") },
    { name: "wrong type effort 7", files: fm("effort: 7\n") },
    { name: "tools as a list", files: fm("tools: [read]\n") },
    {
      name: "misspelled harness-override (Mars info)",
      files: fm("harness-override: {meridian-flow: {permission: read}}\n"),
    },
    { name: "modelInvocable (Mars info)", files: fm("modelInvocable: false\n") },
    {
      name: "Flow block is a scalar (Mars warning)",
      files: fm("harness-overrides: {meridian-flow: read}\n"),
    },
    {
      name: "Flow block value is null (Mars warning)",
      files: fm("harness-overrides: {meridian-flow: {permission: null}}\n"),
    },
    {
      name: "Flow namespace misspelled (Mars warning)",
      files: fm("harness-overrides: {meridian_flow: {permission: read}}\n"),
    },
    { name: "scoped rule on a Flow tool", files: fm('tools: {"write(kb/**)": deny}\n') },
    { name: "no mars.toml", files: (slug) => ({ [`agents/${slug}.md`]: agent("A") }) },
    {
      name: "manifest without schema = 1",
      files: (slug) => ({
        "mars.toml": '[package]\nname = "probe"\nversion = "0.1.0"\n',
        [`agents/${slug}.md`]: agent("A"),
      }),
    },
    {
      name: "manifest with a misspelled table (Mars info)",
      files: (slug) => ({
        "mars.toml": `${MANIFEST}\n[package.tool]\nwrite = "deny"\n`,
        [`agents/${slug}.md`]: agent("A"),
      }),
    },
    {
      name: "[package.tools] with an action Mars cannot read (package-tools.unreadable)",
      files: (slug) => ({
        "mars.toml": `${MANIFEST}\n[package.tools]\nwrite = "bogus"\n`,
        [`agents/${slug}.md`]: agent("A"),
      }),
    },
    { name: "missing skill", files: fm("skills: [nope]\n") },
    {
      name: "skill with a diagnostic (Mars info)",
      files: (slug) => ({
        "mars.toml": MANIFEST,
        [`agents/${slug}.md`]: agent("A", `skills: [${slug}-skill]\n`),
        [`skills/${slug}-skill/SKILL.md`]: skill(`${slug}-skill`, "modelInvocable: false\n"),
      }),
    },
    {
      name: "unavailable subagent",
      files: (slug) => ({
        "mars.toml": MANIFEST,
        [`agents/${slug}.md`]: agent("A", `subagents: [${slug}-child]\n`),
        [`agents/${slug}-child.md`]: agent("Child", "effort: 7\n"),
      }),
    },
    {
      name: "subagent that cannot be invoked",
      files: (slug) => ({
        "mars.toml": MANIFEST,
        [`agents/${slug}.md`]: agent("A", `subagents: [${slug}-child]\n`),
        [`agents/${slug}-child.md`]: agent("Child", "model-invocable: false\n"),
      }),
    },
  ];
  const saves = new Map([
    ["misspelled harness-override (Mars info)", false],
    ["modelInvocable (Mars info)", false],
    ["retired key permission (Mars warning)", true],
    ["retired key disallowed-tools (Mars warning)", true],
    ["Flow block is a scalar (Mars warning)", true],
    ["Flow block value is null (Mars warning)", true],
    ["scoped rule on a Flow tool", true],
    ["missing skill", true],
    ["unavailable subagent", true],
    ["subagent that cannot be invoked", false],
    ["Flow namespace misspelled (Mars warning)", true],
    ["manifest with a misspelled table (Mars info)", false],
    ["skill with a diagnostic (Mars info)", false],
  ]);
  const needsManifest = new Set([
    "no mars.toml",
    "manifest without schema = 1",
    "[package.tools] with an action Mars cannot read (package-tools.unreadable)",
  ]);
  for (const [index, entry] of saveCases.entries()) {
    const kind = saves.has(entry.name)
      ? "saves with a finding"
      : needsManifest.has(entry.name)
        ? "needs a valid manifest"
        : "left out";
    await check(`${kind}: ${entry.name}`, async () => {
      const slug = `u${index}`;
      const name = publish(entry.files(slug));
      const outcome = await savePackage(`packages/${name}/`);
      const files = await workspace.files(USER, {});
      const file = files.files.find((item) => item.slug === slug && item.level === "user");
      const status = files.packages.find(
        (item) => item.level === "user" && item.folder === `packages/${name}/`,
      );
      if (saves.has(entry.name)) {
        assert.equal(outcome.outcome, "saved", JSON.stringify(outcome.findings));
        assert.equal(
          outcome.findings.some(
            (item) => item.severity === "warning" && item.file === `agents/${slug}.md`,
          ) ||
            outcome.findings.some(
              (item) => item.severity === "warning" && item.file === "mars.toml",
            ),
          saves.get(entry.name),
        );
        assert.deepEqual(
          outcome.leftOut,
          entry.name === "unavailable subagent" ? [`agents/${slug}-child.md`] : [],
        );
        assert.deepEqual(file?.unavailableReasons, []);
        const item = await listed(slug);
        assert.ok(item.selection, "no selection");
        const bound = await catalog.resolvePrimary(USER, item.selection);
        assert.ok(bound.ok && bound.revision);
        return;
      }
      assert.ok(file, "the files don't list it");
      assert.ok(
        status?.findings.some(
          (item) =>
            item.severity === "error" &&
            (item.file === `agents/${slug}.md` || !item.file.startsWith("agents/")),
        ),
        "the files show no Error",
      );
      if (needsManifest.has(entry.name)) {
        assert.equal(outcome.outcome, "unchanged");
        assert.ok(
          outcome.findings.some((item) => item.severity === "error"),
          "no reason for not saving",
        );
        assert.equal(
          (await store.readSaved({ userId: USER })).some(
            (row) => row.folder === `packages/${name}/`,
          ),
          false,
        );
        assert.equal(
          (await catalog.list(USER, {})).agents.some((item) => item.slug === slug),
          false,
        );
        return;
      }
      assert.equal(outcome.outcome, "saved", JSON.stringify(outcome.findings));
      assert.ok(outcome.leftOut.includes(`agents/${slug}.md`), `not left out: ${outcome.leftOut}`);
      assert.equal(outcome.findings[0]?.severity, "error", "left-out errors come first");
      assert.equal(status?.state, "unsaved");
      assert.equal(file.change, "added");
      assert.equal(
        (await catalog.list(USER, {})).agents.some((item) => item.slug === slug),
        false,
      );
    });
  }

  const toolCases: Array<{
    name: string;
    frontmatter: string;
    expect: Record<string, unknown>;
    canSave?: boolean;
  }> = [
    {
      name: "sandbox does not set Flow permission",
      frontmatter: "sandbox: read-only\n",
      expect: { permission: "edit" },
    },
    {
      name: "tools: write deny",
      frontmatter: "tools: {write: deny}\n",
      expect: { permission: "read", "disallowed-tools": ["edit_documents"] },
      canSave: false,
    },
    {
      name: "tools: * deny, read allow",
      frontmatter: 'tools: {"*": deny, read: allow}\n',
      expect: { permission: "read", tools: ["read"], "disallowed-tools": ["edit_documents"] },
    },
    {
      name: "tools: * deny",
      frontmatter: 'tools: {"*": deny}\n',
      expect: { tools: [], "disallowed-tools": ["edit_documents"] },
    },
    {
      name: "tools: * deny, write allow",
      frontmatter: 'tools: {"*": deny, write: allow}\n',
      expect: { permission: "edit", tools: ["edit_documents"] },
      canSave: false,
    },
    {
      name: "tools: * deny, glob allow (Flow has no glob: met)",
      frontmatter: 'tools: {"*": deny, glob: allow}\n',
      expect: { tools: [], "disallowed-tools": ["edit_documents"] },
    },
    {
      name: "tools: * deny, bash allow (Flow has no bash: met)",
      frontmatter: 'tools: {"*": deny, bash: allow}\n',
      expect: { tools: [], "disallowed-tools": ["edit_documents"] },
    },
    {
      name: "tools: scoped mcp grant leaves the default tools available",
      frontmatter: 'tools: {"mcp(github)": allow}\n',
      expect: { permission: "edit" },
    },
    {
      name: "tools: * deny, read allow, grep ask (ask runs as allow)",
      frontmatter: 'tools: {"*": deny, read: allow, grep: ask}\n',
      expect: { tools: ["read", "grep"], "disallowed-tools": ["edit_documents"] },
    },
    {
      name: "tools: scoped denies win over grants for write and save_agents",
      frontmatter:
        'tools: {"*": deny, read: allow, write: allow, "write(kb/**)": deny, save_agents: allow, "save_agents(x)": deny}\n',
      expect: { tools: ["read"], "disallowed-tools": ["edit_documents", "save_agents"] },
    },
    {
      name: "tools: unmentioned write and save_agents stay available",
      frontmatter: "tools: {bash: allow, read: allow}\n",
      expect: { permission: "edit" },
      canSave: true,
    },
    {
      name: "tools: write allow, edit deny",
      frontmatter: "tools: {write: allow, edit: deny}\n",
      expect: { permission: "read", "disallowed-tools": ["edit_documents"] },
    },
  ];
  for (const [index, entry] of toolCases.entries()) {
    await check(entry.name, async () => {
      const slug = `n${index}`;
      await publishSaved({
        "mars.toml": MANIFEST,
        [`agents/${slug}.md`]: agent("N", entry.frontmatter),
      });
      const configuration = await resolved(slug);
      assert.partialDeepStrictEqual(configuration, entry.expect);
      if (entry.canSave !== undefined) {
        assert.equal(projectToolPolicy(configuration, "primary").has("save_agents"), entry.canSave);
      }
      if (!("tools" in entry.expect)) assert.equal(configuration.tools, undefined);
      if (!("disallowed-tools" in entry.expect))
        assert.equal(configuration["disallowed-tools"], undefined);
    });
  }

  await check("a model entry sandbox does not set Flow permission", async () => {
    const restricted = "{model: fixture-model, sandbox: read-only}";
    await publishSaved({
      "mars.toml": MANIFEST,
      "agents/model-match.md": agent("Match", `models: [${restricted}]\n`),
      "agents/model-miss.md": agent("Miss", `models: [other-model, ${restricted}]\n`),
    });
    assert.equal((await resolved("model-match")).permission, "edit");
    assert.equal((await resolved("model-miss")).permission, "edit");
  });

  await check(
    "never wider: [package.tools] reaches each Agent, an Agent's own key wins",
    async () => {
      await publishSaved({
        "mars.toml": `${MANIFEST}\n[package.tools]\nwrite = "deny"\nread = "allow"\n`,
        "agents/pt1.md": agent("Plain"),
        "agents/pt2.md": agent("Own", "tools: {write: allow}\n"),
        "agents/pt3.md": agent("Other", "tools: {edit: deny}\n"),
      });
      assert.deepEqual((await resolved("pt1"))["disallowed-tools"], ["edit_documents"]);
      assert.equal((await resolved("pt2"))["disallowed-tools"], undefined);
      assert.deepEqual((await resolved("pt3"))["disallowed-tools"], ["edit_documents"]);
    },
  );

  await check(
    "one bad Agent is left out of its package's Save; the rest of the package and other packages save",
    async () => {
      const name = publish({
        "mars.toml": MANIFEST,
        "agents/good1.md": agent("Good"),
        "agents/bad1.md": agent("Bad", "effort: 7\n"),
      });
      const outcome = await savePackage(`packages/${name}/`);
      assert.equal(outcome.outcome, "saved");
      assert.deepEqual(outcome.leftOut, ["agents/bad1.md"]);
      await resolved("good1");
      assert.equal(
        (await catalog.list(USER, {})).agents.some((item) => item.slug === "bad1"),
        false,
      );
    },
  );

  await check(
    "a broken manifest stays unsaved and its previous version lets its siblings save",
    async () => {
      const name = await publishSaved({ "mars.toml": MANIFEST, "agents/mf1.md": agent("Mf") });
      levels.write(
        "user",
        `packages/${name}/mars.toml`,
        '[package]\nname = "probe"\nversion = "0.1.0"\n',
      );
      levels.write("user", `packages/${name}/agents/mf1.md`, agent("Mf", "model: edited-model\n"));
      const outcome = await savePackage(`packages/${name}/`);
      assert.equal(outcome.outcome, "saved");
      assert.deepEqual(outcome.kept, ["mars.toml"]);
      assert.equal((await resolved("mf1")).model, "edited-model");
      const status = (await workspace.files(USER, {})).packages.find(
        (item) => item.folder === `packages/${name}/`,
      );
      assert.equal(status?.state, "unsaved");
      assert.deepEqual(
        status.changes.map(({ path }) => path),
        [`packages/${name}/mars.toml`],
      );
    },
  );

  await check("fixing a broken Agent: edit the file, Save, and the name is available", async () => {
    levels.write("user", "agents/fix1.md", agent("Fix", "effort: 7\n"));
    const broken = await savePackage("");
    assert.deepEqual(broken.leftOut, ["agents/fix1.md"]);
    assert.equal(
      (await catalog.list(USER, {})).agents.some((item) => item.slug === "fix1"),
      false,
    );
    levels.write("user", "agents/fix1.md", agent("Fix", "effort: high\n"));
    const fixedOutcome = await savePackage("");
    assert.equal(fixedOutcome.outcome, "saved");
    assert.deepEqual(fixedOutcome.leftOut, []);
    const fixed = await listed("fix1");
    assert.deepEqual(fixed.unavailableReasons, []);
    assert.ok(fixed.selection);
    assert.equal((await catalog.resolvePrimary(USER, fixed.selection)).ok, true);
  });

  await check("a bound chat keeps its revision when the file is edited", async () => {
    levels.write("user", "agents/keep1.md", agent("Keep", "model: first-model\n"));
    assert.equal((await savePackage("")).outcome, "saved");
    const before = await resolved("keep1");
    assert.equal(before.model, "first-model");
    const item = await listed("keep1");
    assert.ok(item.selection);
    const bound = await catalog.resolvePrimary(USER, item.selection);
    assert.ok(bound.ok && bound.revision);
    assert.equal(
      await store.bindThread(THREAD, bound.revision.id, bound.configuration, null),
      true,
    );
    levels.write("user", "agents/keep1.md", agent("Keep", "model: second-model\n"));
    assert.equal((await resolved("keep1")).model, "first-model");
    assert.equal((await savePackage("")).outcome, "saved");
    assert.equal((await resolved("keep1")).model, "second-model");
    assert.equal((await store.readThreadBinding(THREAD))?.revision?.id, bound.revision.id);
    const again = await catalog.resolvePrimary(USER, item.selection);
    assert.ok(again.ok && again.revision);
    assert.notEqual(again.revision.id, bound.revision.id);
    assert.equal(again.configuration.model, "second-model");
  });

  await check(
    "a reader bump: a revision an older reader compiled is read again by this one",
    async () => {
      const source = {
        coordinate: "probe/old-reader",
        files: {
          "mars.toml": MANIFEST,
          "agents/b1.md": agent("B", "subagents: [b1-child]\n"),
          "agents/b1-child.md": agent("Child", "mode: subagent\n"),
        },
      };
      const old = (await store.installSource(compilePackage(source, OLD_READER))).definitions.find(
        (row) => row.slug === "b1",
      );
      assert.ok(old);
      await store.settleSave({ userId: USER }, "packages/old-reader/", async () => ({
        value: undefined,
        publish: { packageRevisionId: old.packageRevisionId },
      }));
      levels.write("user", "packages/old-reader/agents/unrelated.md", agent("Unrelated"));
      const reached = await catalog.resolvePrimary(USER, {
        slug: "b1",
        definitionRevisionId: old.id,
      });
      assert.ok(reached.ok && reached.revision);
      assert.equal(reached.revision.grammarVersion, GRAMMAR_VERSION);
      assert.notEqual(reached.revision.id, old.id);
      assert.equal(reached.revision.packageRevisionId, old.packageRevisionId);
    },
  );

  await check(
    "an edit with an error leaves the saved version in use until deletion is saved",
    async () => {
      levels.write("user", "agents/general.md", agent("General", "tools: {edit: deny}\n"));
      assert.equal((await savePackage("")).outcome, "saved");
      const item = await listed("general");
      assert.equal(item.level, "user");
      assert.deepEqual(item.shadows, []);
      levels.write("user", "agents/general.md", "---\nname: [x\n---\n");
      const kept = await savePackage("");
      assert.deepEqual(kept.kept, ["agents/general.md"]);
      assert.deepEqual(kept.leftOut, []);
      assert.equal(kept.outcome, "unchanged");
      const edited = await workspace.files(USER, {});
      assert.equal(
        edited.packages.find((item) => item.level === "user" && !item.folder)?.state,
        "unsaved",
      );
      assert.equal(
        edited.files.find((item) => item.level === "user" && item.path === "agents/general.md")
          ?.change,
        "changed",
      );
      const out = await listed("general");
      assert.equal(out.level, "user");
      assert.deepEqual(out.unavailableReasons, []);
      levels.remove("user", "agents/general.md");
      assert.equal((await savePackage("")).outcome, "saved");
      assert.ok(!(await catalog.list(USER, {})).agents.some((item) => item.slug === "general"));
    },
  );

  await check("a stray line above the frontmatter leaves the Agent out", async () => {
    levels.write("user", "agents/stray.md", `stray\n${agent("Stray", "effort: 7\n")}`);
    const outcome = await savePackage("");
    assert.deepEqual(outcome.leftOut, ["agents/stray.md"]);
    assert.match(
      outcome.findings.map((item) => item.message).join("\n"),
      /first line that is exactly/,
    );
    levels.remove("user", "agents/stray.md");
  });

  await check("two packages bringing one name rename both and hold the bare name", async () => {
    for (const pkg of ["pa", "pb"]) {
      levels.write("user", `packages/${pkg}/mars.toml`, MANIFEST);
      levels.write("user", `packages/${pkg}/agents/twin.md`, agent("Twin"));
    }
    const first = await savePackage("packages/pa/");
    assert.deepEqual(first.renamed, []);
    const second = await savePackage("packages/pb/");
    assert.deepEqual(second.renamed, ["twin is now twin__pa, twin__pb"]);
    const bare = await listed("twin");
    assert.ok(bare.unavailableReasons.length > 0);
    assert.equal(bare.selection, null);
    await resolved("twin__pa");
    await resolved("twin__pb");
  });
} finally {
  await raw.end();
  await db.close();
  await scratch.drop();
}

if (failures.length) {
  console.log(`\n${failures.length} failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("\nall passed");
