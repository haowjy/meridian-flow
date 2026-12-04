import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";

import { mf } from "../stack-cli.mts";

const fixture = JSON.parse(mf("seed", "tools/mf/fixtures/work-with-draft.json", "--json"));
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
console.log(
  "Folder copy preserves its other children and reads each source in the requested Live or Draft view.",
);
