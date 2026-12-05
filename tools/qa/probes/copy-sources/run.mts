import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { setImmediate } from "node:timers/promises";

import postgres from "postgres";
import { applyDevEnvToProcess } from "../../../dev/lib/dev-env.ts";
import { mf } from "../stack-cli.mts";

const fixture = JSON.parse(mf("seed", "tools/mf/fixtures/work-with-draft.json", "--json"));
const { projectId } = fixture;
const work = fixture.works["QA Draft"].handle;
const run = randomUUID().slice(0, 8);
const destination = `kb/QA Copies ${run}`;
const liveFolder = `${destination}/Live`;
const draftFolder = `${destination}/Draft`;
mf("doc", "put", `${liveFolder}/Keep`, "--text", "Existing child");
mf("doc", "put", `${draftFolder}/Keep`, "--text", "Existing child");
const source = "manuscript/QA Draft";
mf("doc", "copy", source, "--to", liveFolder);
mf("doc", "copy", source, "--to", draftFolder, "--draft-work", work);

const live = mf("doc", "read", `${liveFolder}/QA Draft/Chapter`);
const draft = mf("doc", "read", `${draftFolder}/QA Draft/Chapter`);
assert.match(live, /Alpha\.\n\nBeta\.\n\nGamma\./);
assert.match(draft, /Red\.\n\nBeta\.\n\nBlue\./);
for (const folder of [liveFolder, draftFolder]) {
  assert.match(mf("doc", "read", `${folder}/QA Draft/Other`), /The square was empty\./);
  assert.match(mf("doc", "read", `${folder}/Keep`), /Existing child/);
}
// Exercise the app's Copy acknowledgement gate, with an edit held at its transport port.
const { copyDomain } = await import(
  new URL("../../../../apps/app/src/client/query/copy-commands.ts", import.meta.url).href
);
const heldFolder = `${destination}/Held`;
const heldSource = `${source}/Other`;
mf("doc", "put", `${heldFolder}/Keep`, "--text", "Existing child");
const { documentId } = fixture.docs.find((doc: { uri: string }) => doc.uri === heldSource);
const rooms = [{ room: { kind: "live", documentId }, version: new Map([["1", 1]]) }];
let acknowledge!: (flushed: boolean) => void;
const applied = new Promise<boolean>((resolve) => {
  acknowledge = resolve;
});
const kind = copyDomain({
  whenSentAcknowledged: (project: string, pending: unknown) => {
    assert.equal(project, projectId);
    assert.deepEqual(pending, rooms);
    return applied;
  },
}).kinds.copy;
const record = {
  id: randomUUID(),
  body: {
    projectId,
    rooms,
    request: {
      sources: [
        { scheme: "space", path: heldSource, expected: { kind: "file", nodeId: documentId } },
      ],
      destinationScheme: "space",
      destinationFolderPath: heldFolder,
    },
  },
};
const copying = (async () => {
  if ((await kind.ready?.(record, AbortSignal.timeout(20_000))) === false)
    throw new Error("Copy did not receive the source acknowledgement");
  const request = kind.request(record);
  mf(
    "api",
    request.method,
    request.path,
    "--data",
    JSON.stringify({ ...request.body, commandId: record.id }),
  );
})();
try {
  const copiedWhileHeld = await Promise.race([copying.then(() => true), setImmediate(false)]);
  assert.equal(copiedWhileHeld, false, "Copy sent before the held source edit was acknowledged");
  mf(
    "doc",
    "edit",
    heldSource,
    "--find",
    "The square was empty.",
    "--replace",
    "The square filled with lanterns.",
  );
} finally {
  acknowledge(true);
}
await copying;
assert.match(mf("doc", "read", `${heldFolder}/Other`), /The square filled with lanterns\./);

const atomicFolder = `${destination}/Atomic`;
const atomicSource = `manuscript/QA Atomic ${run}`;
const first = `AA-${run}`;
const last = `ZZ-${run}`;
mf("doc", "put", `${atomicSource}/${first}`, "--text", "First child.");
mf("doc", "put", `${atomicSource}/${last}`, "--text", "Last child.");
const { documentId: anchor } = JSON.parse(
  mf("doc", "put", `${atomicFolder}/Keep`, "--text", "Existing child", "--json"),
);

const env = { ...process.env };
applyDevEnvToProcess(process.cwd(), env);
if (!env.DATABASE_URL) throw new Error("No database configured for this checkout");
const db = postgres(env.DATABASE_URL, { max: 1 });
const hook = `qa_copy_${run}`;
const sequence = `${hook}_reached`;
try {
  const [{ parent_id: destinationId }] = await db<{ parent_id: string }[]>`
    select parent_id from tree_nodes where id = ${anchor}
  `;
  assert.match(destinationId, /^[0-9a-f-]{36}$/);
  await db.begin(async (tx) => {
    await tx.unsafe(`create sequence ${sequence}`);
    // The sequence proves the fault ran after the first child, even when Copy rolls back.
    await tx.unsafe(`
      create function ${hook}() returns trigger language plpgsql as $$
      begin
        if new.name = '${last}' and exists (
          select 1 from tree_nodes root join tree_nodes first on first.parent_id = root.id
          where root.id = new.parent_id and root.parent_id = '${destinationId}'
            and first.name = '${first}'
        ) then
          perform nextval('${sequence}');
          raise exception 'QA copy fault on last child';
        end if;
        return new;
      end $$
    `);
    await tx.unsafe(
      `create trigger ${hook} before insert on tree_nodes for each row execute function ${hook}()`,
    );
  });
  const failed = spawnSync("./mf", ["doc", "copy", atomicSource, "--to", atomicFolder, "--json"], {
    encoding: "utf8",
  });
  if (failed.error) throw failed.error;
  const [{ is_called }] = await db.unsafe<{ is_called: boolean }[]>(
    `select is_called from ${sequence}`,
  );
  assert.equal(
    is_called,
    true,
    "the injected failure did not reach the last child after inserting the first",
  );
  assert.notEqual(failed.status, 0, failed.stdout);
  const children = await db<{ name: string }[]>`
    select name from tree_nodes where parent_id = ${destinationId} and trashed_at is null
  `;
  assert.deepEqual(
    children.map(({ name }) => name),
    ["Keep"],
  );
} finally {
  try {
    await db.begin(async (tx) => {
      await tx.unsafe(`drop trigger if exists ${hook} on tree_nodes`);
      await tx.unsafe(`drop function if exists ${hook}()`);
      await tx.unsafe(`drop sequence if exists ${sequence}`);
    });
  } finally {
    await db.end();
  }
}
console.log(
  "Copy read the requested room, included the acknowledged edit, and left no partial root after the last child failed.",
);
