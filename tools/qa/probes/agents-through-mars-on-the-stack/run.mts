import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { deserializeTransport } from "@meridian/contracts/protocol";
import postgres from "postgres";
import { agentFixture } from "../../../../apps/server/server/test-support/agent-fixture.ts";
import { applyDevEnvToProcess } from "../../../dev/lib/dev-env.ts";
import { loopbackOrigin } from "../../../dev/lib/dev-ports.ts";
import { requireRunningStack } from "../../../dev/lib/dev-stack.ts";

const root = process.cwd();
const mf = (...args: string[]) => {
  const run = spawnSync("./mf", args, { cwd: root, encoding: "utf8" });
  const output = `${run.stdout}${run.stderr}`;
  if (run.status !== 0) throw new Error(output);
  return output;
};
const serverUrl = () => {
  if (process.env.MF_SERVER_URL) return process.env.MF_SERVER_URL;
  return loopbackOrigin(requireRunningStack(root).ports.server);
};
const http = (method: string, path: string, body?: unknown) => {
  const out = execFileSync(
    "curl",
    [
      "-s",
      "-X",
      method,
      "-H",
      "content-type: application/json",
      "-w",
      "\n%{http_code}",
      ...(body === undefined ? [] : ["-d", JSON.stringify(body)]),
      `${serverUrl()}${path}`,
    ],
    { encoding: "utf8" },
  );
  const cut = out.lastIndexOf("\n");
  return { status: Number(out.slice(cut + 1)), body: out.slice(0, cut) };
};
const value = (text: string) => deserializeTransport(JSON.parse(text));

const env = { ...process.env };
applyDevEnvToProcess(root, env);
if (!env.DATABASE_URL) throw new Error("No database configured for the checkout");
const sql = postgres(env.DATABASE_URL, { max: 1 });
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
const threadId = (created: string) => /([0-9a-f-]{36})/.exec(created)?.[1] as string;

const projectId = mf("project", "default").trim();
const folder = `packages/agent-gate-${randomUUID()}/`;
const fixturePaths: string[] = [];
const saveFixture = () => {
  const saved = http("POST", "/api/agents/save", {
    projectId,
    commandId: randomUUID(),
    level: "project",
    folder,
  });
  assert.equal(saved.status, 200, saved.body);
  const [outcome] = value(saved.body).outcomes;
  return outcome;
};

try {
  await check("General is listed at the built-in level", async () => {
    const listed = http("GET", `/api/agents?projectId=${projectId}`);
    assert.equal(listed.status, 200, listed.body);
    const general = value(listed.body).agents.find(
      (agent: { slug: string }) => agent.slug === "general",
    );
    assert.equal(general?.level, "builtin");
    assert.ok(general.selection, "General has no selection");
  });

  for (const [path, text] of Object.entries(agentFixture().files)) {
    const fixturePath = `.mars/${folder}${path}`;
    mf("doc", "put", fixturePath, `--text=${text}`);
    fixturePaths.push(fixturePath);
  }
  const installed = saveFixture();
  assert.equal(installed.outcome, "saved", JSON.stringify(installed));
  assert.deepEqual(installed.leftOut, []);

  await check("a file with an Error is left out of the Save and no chat binds it", async () => {
    const slug = `gate-${Date.now().toString(36)}`;
    const path = `.mars/agents/${slug}.md`;
    mf(
      "doc",
      "put",
      path,
      // `=` form: the parser reads a separate value that starts with a dash as another option.
      "--text=---\nname: Gate\neffort: 7\n---\n\nBody.\n",
    );
    try {
      const saved = http("POST", "/api/agents/save", {
        projectId,
        commandId: randomUUID(),
        level: "project",
        folder: "",
      });
      assert.equal(saved.status, 200, "a Save is a result, never an HTTP error");
      const [outcome] = value(saved.body).outcomes;
      assert.ok(outcome.leftOut.includes(`agents/${slug}.md`), `not left out: ${outcome.leftOut}`);
      assert.ok(
        outcome.findings.some(
          (finding: { file: string; severity: string }) =>
            finding.file === `agents/${slug}.md` && finding.severity === "error",
        ),
      );
      const listed = value(http("GET", `/api/agents?projectId=${projectId}`).body).agents.find(
        (agent: { slug: string }) => agent.slug === slug,
      );
      assert.equal(listed, undefined, "an Agent with no good Save must not enter the catalog");
    } finally {
      mf("doc", "rm", path);
    }
  });

  await check(
    "Fixture Reviewer's write to a manuscript is refused and the document does not exist",
    async () => {
      const id = threadId(
        mf("thread", "create", "--agent", "fixture-reviewer", "--title", "gate reviewer"),
      );
      const path = `manuscript/agent-gate-${randomUUID()}`;
      const script = JSON.stringify({
        steps: [
          { toolCalls: [{ name: "write", args: { path, content: "Scene." } }] },
          { text: "Write attempt complete." },
        ],
      });
      const sent = mf("thread", "send", id, "write a scene", "--mock", script);
      assert.match(sent, /permission_denied/);
      assert.match(sent, /This agent has no .*write.* tool/);
      assert.throws(() => mf("doc", "read", path), /No live document/);
    },
  );

  await check("both children Fixture Writer spawns are bound read", async () => {
    const id = threadId(
      mf("thread", "create", "--agent", "fixture-writer", "--title", "gate writer"),
    );
    const spawn = (name: string) => ({
      name: "spawn",
      args: { agent: "fixture-reviewer", prompt: "Check chapter 1.", name },
    });
    const script = JSON.stringify({
      steps: [
        {
          text: "Asking for checks.",
          toolCalls: [spawn("scene check"), spawn("dialogue check")],
        },
        { text: "Done." },
      ],
    });
    mf("thread", "send", id, "check chapter 1", "--mock", script);
    const rows = await sql<{ name: string; permission: string }[]>`
      select t.title as name, b.configuration->>'permission' as permission
      from threads t join thread_agent_bindings b on b.thread_id = t.id
      where t.root_thread_id = ${id} and t.id <> ${id}`;
    assert.equal(rows.length, 2, `expected two children, found ${JSON.stringify(rows)}`);
    for (const row of rows) assert.equal(row.permission, "read", `${row.name} is not read-only`);
  });
} finally {
  try {
    for (const path of fixturePaths) mf("doc", "rm", path);
    if (fixturePaths.length) saveFixture();
  } finally {
    await sql.end();
  }
}
if (failures.length) {
  console.log(`\n${failures.length} failed: ${failures.join("; ")}`);
  process.exit(1);
}
console.log("\nall passed");
