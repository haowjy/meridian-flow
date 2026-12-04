import {
  createAgentEditCodecFactory,
  createEditCore,
  createReplyMutations,
  createStaticDocumentLinks,
  documentObservation,
  type EditItem,
  editToolInputSchema,
  numberedView,
  type ObservationFrontier,
  renderAgentEditResult,
  type ShownBlock,
  toEditCommand,
  type WriteContext,
  type WriteOutcome,
} from "@meridian/agent-edit/integration";
import { createInMemoryHost } from "@meridian/agent-edit/test-support";
import { parseLoroRoomName } from "@meridian/contracts/protocol";
import { mdxCodec } from "@meridian/markup";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import type { Node as PMNode } from "prosemirror-model";

const schema = buildDocumentSchema();
const codec = createAgentEditCodecFactory(mdxCodec({ schema }));
let checks = 0;
const fail = (what: string, detail: unknown): never => {
  console.error(`FAIL: ${what}`);
  console.error(typeof detail === "string" ? detail : JSON.stringify(detail, null, 2));
  process.exit(1);
};
const check = (ok: boolean, what: string, detail?: unknown) => {
  if (!ok) fail(what, detail);
  checks += 1;
};

const paragraph = (id: string, text: string) =>
  schema.nodes.paragraph.create({ id }, text ? schema.text(text) : null);
const texts = (blocks: readonly PMNode[]) => blocks.map((block) => block.textContent);

function chat(threadId: string, turnId: string) {
  const frontiers = new Map<string, ObservationFrontier[]>();
  const shown = new Map<string, ShownBlock[]>();
  const reply = createReplyMutations();
  let planning = new Map<string, ObservationFrontier[]>();
  let planningShown = new Map<string, ShownBlock[]>();
  const context = (): WriteContext => ({
    threadId,
    turnId,
    responseIdentity: { modelResponseId: `${turnId}-response` },
    frontiers: {
      recording: async (documentId) => documentObservation(frontiers.get(documentId) ?? []),
      planning: async (documentId) => documentObservation(planning.get(documentId) ?? []),
      planningShown: async (documentId) => planningShown.get(documentId) ?? [],
      reply,
    },
  });
  return {
    turnId,
    request() {
      planning = new Map(frontiers);
      planningShown = new Map([...shown].map(([doc, blocks]) => [doc, [...blocks]]));
      reply.clear();
    },
    record(outcome: WriteOutcome) {
      const room = outcome.frontier && parseLoroRoomName(outcome.frontier.room);
      if (!room || room.kind === "tree") return outcome;
      frontiers.set(room.documentId, [
        ...(frontiers.get(room.documentId) ?? []),
        outcome.frontier as ObservationFrontier,
      ]);
      const blocks = shown.get(room.documentId) ?? [];
      for (const group of outcome.result.blocks ?? [])
        if (group.extent === "full")
          for (const item of group.items)
            if (item.blockId !== undefined) blocks.push({ blockId: item.blockId, body: item.body });
      shown.set(room.documentId, blocks);
      return outcome;
    },
    context,
  };
}

const host = createInMemoryHost(schema);
const coreFor = (draftId: string | null) => {
  const chatRooms = host.chat(draftId);
  return createEditCore({
    view: numberedView,
    rooms: chatRooms.rooms,
    ordinals: host.ordinals,
    schema,
    codec,
    links: createStaticDocumentLinks(),
    documentEdits: chatRooms.documentEdits,
    authorOfTurn: async (turn) => (turn === "t-other" ? "agent (c7)" : null),
  });
};
const core = coreFor(null);
const file = (documentId: string) => ({ path: `${documentId}.md`, documentId });
const text = (outcome: WriteOutcome) => renderAgentEditResult(outcome.result);
const run = <T,>(work: () => Promise<T>) => host.command(work);

await host.seed("ch1", [
  paragraph("p1", "The rain fell on the roof. Mara waited by the door."),
  paragraph("p2", "Nobody came that night."),
  paragraph("p3", "In the morning the road was gone."),
]);
const c1 = chat("thread-1", "t1");
c1.request();
const read1 = c1.record(await core.read({ ...file("ch1") } as never, c1.context()));
check(!read1.isError, "read succeeds", text(read1));
const labels = read1.result.blocks?.[0]?.items.map((item) => item.hash) ?? [];
check(labels.length === 3, "read shows three blocks", read1.result);

await host.writerEdit("ch1", (blocks) =>
  blocks.map((block) =>
    block.attrs.id === "p1"
      ? paragraph("p1", "The rain hammered the tin roof. Mara waited by the door.")
      : block,
  ),
);

c1.request();
const write1 = c1.record(
  await run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch1"),
        edits: [
          {
            oldText: "The rain fell on the roof. Mara waited by the door.",
            newText: "The rain fell on the roof. Mara paced the hall, listening.",
          },
        ],
      } as never,
      c1.context(),
    ),
  ),
);
check(!write1.isError, "AI write succeeds", text(write1));
const afterWrite = texts(await host.live("ch1"));
check(
  afterWrite[0] === "The rain hammered the tin roof. Mara paced the hall, listening.",
  "the writer's sentence survives the AI's rewrite of the other",
  afterWrite,
);
const concurrent = write1.result.concurrent?.groups ?? [];
check(
  concurrent.some(
    (group) => group.author === "the user" && (group.changed ?? []).includes(labels[0]),
  ),
  "the result names the writer's change",
  { concurrent, text: text(write1) },
);
check(
  host.records.length === 1 && host.records[0].delta !== null,
  "the write's record holds its delta",
  host.records,
);

c1.request();
const write2 = c1.record(
  await run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch1"),
        edits: [
          {
            oldText: "In the morning the road was gone.",
            newText: "By morning the road had washed away.",
          },
        ],
      } as never,
      c1.context(),
    ),
  ),
);
check(!write2.isError, "a second write in the turn succeeds", text(write2));
check(
  !(write2.result.concurrent?.groups ?? []).length,
  "the chat's own earlier write is not listed as someone else's",
  write2.result.concurrent,
);

await host.writerEdit("ch1", (blocks) =>
  blocks.map((block) =>
    block.attrs.id === "p2" ? paragraph("p2", "Nobody came that night, or the next.") : block,
  ),
);
const undone = await host.undoTurn("ch1", "t1");
check(undone.taken === 2, "turn Undo takes both writes back", undone);
const afterUndo = texts(await host.live("ch1"));
check(
  afterUndo[0] === "The rain hammered the tin roof. Mara waited by the door." &&
    afterUndo[1] === "Nobody came that night, or the next." &&
    afterUndo[2] === "In the morning the road was gone.",
  "turn Undo leaves the writer's words",
  afterUndo,
);

const edits = await core.read({ ...file("ch1"), format: "edits" } as never, c1.context());
check(
  !edits.isError && /e1/.test(text(edits)) && /e2/.test(text(edits)),
  "edits lists e1 and e2",
  text(edits),
);

const c2 = chat("thread-2", "t-other");
c2.request();
const read2 = c2.record(await core.read({ ...file("ch1") } as never, c2.context()));
const labels2 = read2.result.blocks?.[0]?.items.map((item) => item.hash) ?? [];
c1.request();
c1.record(await core.read({ ...file("ch1") } as never, c1.context()));
c1.request();
await run(() =>
  core.write(
    {
      command: "edit",
      ...file("ch1"),
      edits: [
        { oldText: "Nobody came that night, or the next.", newText: "The night stayed empty." },
      ],
    } as never,
    c2.context(),
  ),
);
await host.writerEdit("ch1", (blocks) => blocks.filter((block) => block.attrs.id !== "p3"));
const write3 = c1.record(
  await run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch1"),
        edits: [{ in: labels2[0], newText: "Thunder answered.", position: "after" }],
      } as never,
      c1.context(),
    ),
  ),
);
const groups3 = write3.result.concurrent?.groups ?? [];
check(
  groups3.some((group) => group.author === "agent (c7)") &&
    groups3.some((group) => group.author === "the user" && group.removed?.includes(labels2[2])),
  "the listing names the other chat and the writer's removal",
  { groups3, text: text(write3) },
);

const intoEmpty = async (item: Omit<EditItem, "in">, want: string, what: string) => {
  await host.writerEdit("ch1", () => []);
  c1.request();
  const read = c1.record(await core.read({ ...file("ch1") } as never, c1.context()));
  const empty = read.result.blocks?.[0]?.items[0]?.hash;
  c1.request();
  const write = c1.record(
    await run(() =>
      core.write(
        { command: "edit", ...file("ch1"), edits: [{ ...item, in: empty }] },
        c1.context(),
      ),
    ),
  );
  const live = texts(await host.live("ch1")).join("|");
  check(!write.isError && live === want, what, { live, result: text(write) });
  const listed = (write.result.blocks ?? []).flatMap((group) =>
    group.items.map((item) => item.body),
  );
  check(
    want.split("|").every((line) => listed.some((body) => body.includes(line))),
    `${what}: the result lists every written block`,
    text(write),
  );
};
await intoEmpty(
  { position: "after", newText: "One.\n\nTwo.\n\nThree." },
  "One.|Two.|Three.",
  "three paragraphs go after the empty one",
);
await intoEmpty(
  { position: "after", newText: "After." },
  "After.",
  "a paragraph goes after the empty one",
);
const created = await run(() =>
  core.write(
    { command: "create", ...file("ch2"), content: "# Two\n\nFresh text." } as never,
    c1.context(),
  ),
);
check(
  !created.isError && texts(await host.live("ch2")).join("|") === "Two|Fresh text.",
  "create writes a new document",
  text(created),
);

await host.seed("ch3", [paragraph("q1", "Alpha one. Alpha two."), paragraph("q2", "Beta.")]);
const c3 = chat("thread-3", "t3");
c3.request();
c3.record(await core.read({ ...file("ch3") } as never, c3.context()));
await host.writerEdit("ch3", (blocks) =>
  blocks.map((block) => (block.attrs.id === "q1" ? paragraph("q1", "Alpha two.") : block)),
);
await host.compact("ch3");
c3.request();
const write6 = c3.record(
  await run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch3"),
        edits: [{ oldText: "Alpha one. Alpha two.", newText: "Alpha one. Alpha TWO." }],
      } as never,
      c3.context(),
    ),
  ),
);
const ch3 = texts(await host.live("ch3"));
check(
  !write6.isError && ch3[0] === "Alpha TWO." && ch3[1] === "Beta.",
  "a write planned on the transcript keeps the writer's deletion",
  { ch3, text: text(write6) },
);

await host.seed("ch4", [paragraph("r1", "Base alpha."), paragraph("r2", "Base beta.")]);
const c4 = chat("thread-4", "t4");
c4.request();
c4.record(await core.read({ ...file("ch4") } as never, c4.context()));
c4.request();
const write7 = c4.record(
  await run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch4"),
        edits: [{ oldText: "Base beta.", newText: "AI beta." }],
      } as never,
      c4.context(),
    ),
  ),
);
check(!write7.isError, "the chat's first write lands", text(write7));
await host.undoTurn("ch4", "t4");
check(
  texts(await host.live("ch4"))[1] === "Base beta.",
  "turn Undo restores the text",
  await host.live("ch4"),
);
c4.request();
const write8 = c4.record(
  await run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch4"),
        edits: [{ oldText: "Base beta.", newText: "Draft beta." }],
      } as never,
      c4.context(),
    ),
  ),
);
const ch4 = texts(await host.live("ch4"));
check(
  !write8.isError && ch4.join("|") === "Base alpha.|Draft beta.",
  "an exact find of text restored since the chat's read lands",
  { ch4, text: text(write8) },
);

await host.seed("ch5", [paragraph("s1", "Keep."), paragraph("s2", "Target")]);
const c5 = chat("thread-5", "t5");
c5.request();
c5.record(await core.read({ ...file("ch5") } as never, c5.context()));
await host.writerEdit("ch5", (blocks) =>
  blocks.map((block) => (block.attrs.id === "s2" ? paragraph("s2", "Target typed") : block)),
);
c5.request();
const write9 = c5.record(
  await run(() =>
    core.write(
      { command: "edit", ...file("ch5"), edits: [{ oldText: "Target", newText: "" }] } as never,
      c5.context(),
    ),
  ),
);
const ch5 = texts(await host.live("ch5"));
const receipt = text(write9);
check(
  !write9.isError && ch5.join("|") === "Keep.|Target typed",
  "a removal that did not read the writer's typing comes back in the room",
  { ch5, text: receipt },
);
check(!/removed:/.test(receipt), "the receipt does not list the paragraph as removed", receipt);

const draftCore = coreFor("d1");
const draftText = async (doc: string) => texts(await host.draft(doc, "d1"));
await host.seed("ch6", [
  paragraph("u1", "The gate was shut."),
  paragraph("u2", "Rain all night."),
  paragraph("u3", "The dog slept."),
]);
const d9 = chat("thread-9", "t9");
d9.request();
const read9 = d9.record(await draftCore.read({ ...file("ch6") } as never, d9.context()));
check(
  !read9.isError && read9.frontier?.room === "fork:d1:ch6",
  "a Draft chat reads its fork room",
  read9.frontier,
);
d9.request();
for (const [oldText, newText] of [
  ["The gate was shut.", "The iron gate was shut."],
  ["Rain all night.", "Rain fell all night."],
] as const) {
  const written = d9.record(
    await run(() =>
      draftCore.write(
        { command: "edit", ...file("ch6"), edits: [{ oldText, newText }] } as never,
        d9.context(),
      ),
    ),
  );
  check(!written.isError, "a Draft chat's write lands", text(written));
}
check(
  (await draftText("ch6")).join("|") ===
    "The iron gate was shut.|Rain fell all night.|The dog slept." &&
    texts(await host.live("ch6")).join("|") === "The gate was shut.|Rain all night.|The dog slept.",
  "the writes land in the draft and leave Live",
  { draft: await draftText("ch6"), live: texts(await host.live("ch6")) },
);
check(
  host.records.at(-1)?.room.kind === "fork",
  "the write's record names the fork room",
  host.records.at(-1)?.room,
);
check(
  (await host.press("apply", "ch6", "d1", ["u1"])) === 1 &&
    texts(await host.live("ch6"))[0] === "The iron gate was shut.",
  "the writer applies one paragraph",
  texts(await host.live("ch6")),
);
d9.request();
const rewrite9 = d9.record(
  await run(() =>
    draftCore.write(
      {
        command: "edit",
        ...file("ch6"),
        edits: [{ oldText: "The iron gate was shut.", newText: "The iron gate was shut tight." }],
      } as never,
      d9.context(),
    ),
  ),
);
check(
  !rewrite9.isError &&
    (await draftText("ch6"))[0] === "The iron gate was shut tight." &&
    texts(await host.live("ch6"))[0] === "The iron gate was shut.",
  "the next write after an Apply plans on the fork: no duplicate, Live keeps the applied text",
  { draft: await draftText("ch6"), live: texts(await host.live("ch6")), text: text(rewrite9) },
);
d9.request();
const changes9 = d9.record(
  await draftCore.read({ ...file("ch6"), format: "changes" } as never, d9.context()),
);
const listed9 = text(changes9);
check(
  !changes9.isError &&
    listed9.includes("shut{++ tight++}.") &&
    listed9.includes("Rain {++fell ++}all night.") &&
    !listed9.includes("dog"),
  'format "changes" shows each pending change as CriticMarkup, and nothing else',
  listed9,
);

await host.restoreTurn("ch6", "d1", "t9");
const changes10 = await draftCore.read(
  { ...file("ch6"), format: "changes" } as never,
  d9.context(),
);
check(
  (await draftText("ch6")).join("|") === "The gate was shut.|Rain all night.|The dog slept." &&
    texts(await host.live("ch6"))[0] === "The iron gate was shut." &&
    text(changes10).includes("The {--iron --}gate was shut."),
  "the restore press reverts the fork, the applied write too, and leaves Live",
  { draft: await draftText("ch6"), live: texts(await host.live("ch6")), changes: text(changes10) },
);
const liveChanges = await core.read({ ...file("ch6"), format: "changes" } as never, d9.context());
check(
  !liveChanges.isError && text(liveChanges).includes("No changes: this chat writes to live."),
  "a Live chat's changes read succeeds and says it writes to live",
  text(liveChanges),
);

await host.seed("ch7", [paragraph("v1", "Kade ran. The bell rang."), paragraph("v2", "Dusk.")]);
const d11 = chat("thread-11", "t11");
d11.request();
d11.record(await core.read({ ...file("ch7") } as never, d11.context()));
await host.writerEdit("ch7", (blocks) =>
  blocks.map((block) =>
    block.attrs.id === "v1" ? paragraph("v1", "Kade sprinted. The bell rang.") : block,
  ),
);
d11.request();
const write11 = d11.record(
  await run(() =>
    draftCore.write(
      {
        command: "edit",
        ...file("ch7"),
        edits: [
          { oldText: "Kade ran. The bell rang.", newText: "Kade ran. The bell tolled twice." },
        ],
      } as never,
      d11.context(),
    ),
  ),
);
check(
  !write11.isError &&
    (await draftText("ch7"))[0] === "Kade sprinted. The bell tolled twice." &&
    texts(await host.live("ch7"))[0] === "Kade sprinted. The bell rang.",
  "a chat switched from Live to Draft plans on its Live read",
  { draft: await draftText("ch7"), live: texts(await host.live("ch7")), text: text(write11) },
);
check(
  (write11.result.concurrent?.groups ?? []).some((group) => group.author === "the user"),
  "the report names the writer's forwarded Live change as the user's",
  text(write11),
);

await host.seed("ch8", [paragraph("w1", "One."), paragraph("w2", "Two.")]);
const d12 = chat("thread-12", "t12");
d12.request();
d12.record(await draftCore.read({ ...file("ch8") } as never, d12.context()));
d12.request();
d12.record(
  await run(() =>
    draftCore.write(
      {
        command: "edit",
        ...file("ch8"),
        edits: [{ oldText: "One.", newText: "One, said Mara." }],
      } as never,
      d12.context(),
    ),
  ),
);
d12.request();
d12.record(
  await run(() =>
    draftCore.write(
      {
        command: "edit",
        ...file("ch8"),
        edits: [{ oldText: "Two.", newText: "Two, said Kade." }],
      } as never,
      d12.context(),
    ),
  ),
);
await host.writerEdit(
  "ch8",
  (blocks) => blocks.map((block) => (block.attrs.id === "w1" ? paragraph("w1", "Uno.") : block)),
  "d1",
);
d12.request();
const undo12 = await run(() =>
  draftCore.write({ command: "undo", ...file("ch8"), count: 2 } as never, d12.context()),
);
const draft12 = await draftText("ch8");
check(
  !undo12.isError &&
    draft12.join("|") === "Uno.|Two." &&
    texts(await host.live("ch8")).join("|") === "One.|Two." &&
    /e2/.test(text(undo12)) &&
    /e1/.test(text(undo12)) &&
    !/stays/.test(text(undo12)),
  "the model's undo in a draft takes both edits back and keeps the writer's text",
  { draft: draft12, live: texts(await host.live("ch8")), text: text(undo12) },
);

await host.seed("ch9", [paragraph("x1", "Plain line.")]);
const c13 = chat("thread-13", "t13");
c13.request();
c13.record(await core.read({ ...file("ch9") } as never, c13.context()));
const rewrite = () =>
  run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch9"),
        edits: [{ oldText: "Plain line.", newText: "Bright line." }],
      } as never,
      c13.context(),
    ),
  );
c13.request();
c13.record(await rewrite());
await host.undoTurn("ch9", "t13");
c13.request();
const landed13 = c13.record(await rewrite());
check(
  !landed13.isError && texts(await host.live("ch9"))[0] === "Bright line.",
  "after turn Undo, the retry quotes restored text and finds it in the room",
  { live: texts(await host.live("ch9")), text: text(landed13) },
);

await host.seed("ch10", [paragraph("y1", "Gone soon.")]);
await host.writerEdit("ch10", () => [], "d1");
const d14 = chat("thread-14", "t14");
d14.request();
d14.record(await draftCore.read({ ...file("ch10") } as never, d14.context()));
d14.request();
const write14 = d14.record(
  await run(() =>
    draftCore.write(
      {
        command: "edit",
        ...file("ch10"),
        edits: [{ position: "before", newText: "One.\n\nTwo.\n\nThree." }],
      } as never,
      d14.context(),
    ),
  ),
);
const listed14 = (write14.result.blocks ?? []).flatMap((group) =>
  group.items.map((item) => item.body),
);
check(
  !write14.isError &&
    (await draftText("ch10")).join("|") === "One.|Two.|Three." &&
    texts(await host.live("ch10")).join("|") === "Gone soon." &&
    ["One.", "Two.", "Three."].every((line) => listed14.some((body) => body.includes(line))),
  "a Draft chat's write into an emptied draft lands in the fork and lists every block",
  { draft: await draftText("ch10"), live: texts(await host.live("ch10")), text: text(write14) },
);

await host.seed("ch11", [paragraph("z1", "Base opening. The bell rang.")]);
await host.writerEdit("ch11", () => [paragraph("z1", "Draft opening. The bell rang.")], "d1");
const c15 = chat("thread-15", "t15");
c15.request();
c15.record(await draftCore.read({ ...file("ch11") } as never, c15.context()));
await host.writerEdit("ch11", () => [paragraph("z1", "Writer opening. The bell rang.")]);
c15.request();
const write15 = c15.record(
  await run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch11"),
        edits: [
          { oldText: "Draft opening. The bell rang.", newText: "Draft opening. The bell tolled." },
        ],
      } as never,
      c15.context(),
    ),
  ),
);
check(
  !write15.isError &&
    texts(await host.live("ch11"))[0] === "Writer opening. The bell tolled." &&
    !(await draftText("ch11"))[0].includes("DraftDraft"),
  "a chat switched from Draft to Live keeps the writer's Live typing",
  { live: texts(await host.live("ch11")), draft: await draftText("ch11"), text: text(write15) },
);

await host.seed("ch12", [paragraph("k1", "Kade ran. The bell rang."), paragraph("k2", "Dusk.")]);
const c16 = chat("thread-16", "t16");
c16.request();
c16.record(await draftCore.read({ ...file("ch12") } as never, c16.context()));
await host.writerEdit("ch12", (blocks) =>
  blocks.map((block) =>
    block.attrs.id === "k1" ? paragraph("k1", "Kade sprinted. The bell rang.") : block,
  ),
);
c16.request();
const write16 = c16.record(
  await run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch12"),
        edits: [
          { oldText: "Kade ran. The bell rang.", newText: "Kade ran. The bell tolled twice." },
        ],
      } as never,
      c16.context(),
    ),
  ),
);
check(
  !write16.isError &&
    texts(await host.live("ch12"))[0] === "Kade sprinted. The bell tolled twice." &&
    (write16.result.concurrent?.groups ?? []).some((group) => group.author === "the user"),
  "a chat switched from Draft to Live plans on its Draft read and names the writer's change",
  { live: texts(await host.live("ch12")), text: text(write16) },
);

await host.seed("ch13", [paragraph("g1", "Kade ran. The bell rang."), paragraph("g2", "Dusk.")]);
const c17 = chat("thread-17", "t17");
c17.request();
c17.record(await core.read({ ...file("ch13") } as never, c17.context()));
await host.writerEdit("ch13", (blocks) =>
  blocks.map((block) =>
    block.attrs.id === "g1" ? paragraph("g1", "Kade sprinted. The bell rang.") : block,
  ),
);
await host.compact("ch13");
c17.request();
const write17 = c17.record(
  await run(() =>
    draftCore.write(
      {
        command: "edit",
        ...file("ch13"),
        edits: [
          { oldText: "Kade ran. The bell rang.", newText: "Kade ran. The bell tolled twice." },
        ],
      } as never,
      c17.context(),
    ),
  ),
);
check(
  !write17.isError && (await draftText("ch13"))[0] === "Kade sprinted. The bell tolled twice.",
  "a Live read below the cutoff, then a Draft write: the transcript keeps the writer's word",
  { draft: await draftText("ch13"), text: text(write17) },
);

await host.seed("ch14", [paragraph("m1", "The tower stood."), paragraph("m2", "Wind.")]);
await host.writerEdit(
  "ch14",
  (blocks) => [
    schema.nodes.paragraph.create({ id: "m1", level: 2 }, schema.text("The old tower stood.")),
    paragraph("m3", "A crow called."),
    blocks[1],
  ],
  "d1",
);
const c18 = chat("thread-18", "t18");
c18.request();
c18.record(await draftCore.read({ ...file("ch14") } as never, c18.context()));
check(
  (await host.press("apply", "ch14", "d1", ["m3"])) === 1 &&
    texts(await host.live("ch14")).join("|") === "The tower stood.|A crow called.|Wind.",
  "the writer applies the new paragraph, its text with it",
  texts(await host.live("ch14")),
);
c18.request();
const apply18 = c18.record(
  await run(() =>
    draftCore.write(
      {
        command: "edit",
        ...file("ch14"),
        edits: [{ oldText: "A crow called.", newText: "A crow called twice." }],
      } as never,
      c18.context(),
    ),
  ),
);
check(
  !apply18.isError &&
    (await draftText("ch14")).join("|") === "The old tower stood.|A crow called twice.|Wind." &&
    texts(await host.live("ch14")).join("|") === "The tower stood.|A crow called.|Wind.",
  "a write after an Apply plans on the read: no duplicate, Live keeps what was applied",
  { draft: await draftText("ch14"), live: texts(await host.live("ch14")), text: text(apply18) },
);
check((await host.press("discard", "ch14", "d1", ["m1"])) === 1, "the writer discards the heading");
c18.request();
const discard18 = c18.record(
  await run(() =>
    draftCore.write(
      {
        command: "edit",
        ...file("ch14"),
        edits: [{ oldText: "## The old tower stood.", newText: "## The old tower stood alone." }],
      } as never,
      c18.context(),
    ),
  ),
);
const draft18 = await host.draft("ch14", "d1");
check(
  !discard18.isError &&
    draft18[0].textContent === "The old tower stood alone." &&
    draft18[0].attrs.level === 2 &&
    texts(await host.live("ch14")).join("|") === "The tower stood.|A crow called.|Wind.",
  "a write after Discard reopens the old words and heading in Draft, leaving Live untouched",
  { draft: texts(draft18), level: draft18[0].attrs.level, text: text(discard18) },
);

await host.seed("press-attribution", [
  paragraph("p1", "The tower stood."),
  paragraph("p2", "Wind."),
]);
await host.writerEdit(
  "press-attribution",
  ([first, second]) => [
    schema.nodes.paragraph.create({ id: "p1", level: 2 }, first.content),
    second,
  ],
  "d1",
);
const pressChat = chat("thread-press-attribution", "turn-press-attribution");
pressChat.request();
const pressRead = pressChat.record(
  await draftCore.read({ ...file("press-attribution") } as never, pressChat.context()),
);
const [headingLabel] = pressRead.result.blocks?.[0]?.items.map((item) => item.hash) ?? [];
check(
  (await host.press("discard", "press-attribution", "d1", ["p1"])) === 1,
  "the writer discards a heading whose text was unchanged",
);
pressChat.request();
const pressReceipt = pressChat.record(
  await run(() =>
    draftCore.write(
      {
        command: "edit",
        ...file("press-attribution"),
        edits: [{ oldText: "Wind.", newText: "A cold wind." }],
      } as never,
      pressChat.context(),
    ),
  ),
);
check(
  !pressReceipt.isError &&
    !(await host.draft("press-attribution", "d1"))[0].attrs.level &&
    (pressReceipt.result.concurrent?.groups ?? []).some(
      (group) =>
        group.author === "the user's Apply or Discard" && group.changed?.includes(headingLabel),
    ),
  "the next write receipt attributes the heading's removal to Discard",
  text(pressReceipt),
);

await host.seed("ch15", [
  paragraph("n1", "First."),
  paragraph("n2", "plain"),
  paragraph("n3", "Noted text."),
]);
await host.writerEdit(
  "ch15",
  (blocks) => [
    blocks[1].attrs.id === "n2" ? paragraph("n2", "plain {++odd++} ~~} x ~> y") : blocks[1],
    blocks[2],
    blocks[0],
  ],
  "d1",
);
const changes19 = text(
  await draftCore.read(
    { ...file("ch15"), format: "changes" } as never,
    chat("thread-19", "t19").context(),
  ),
);
check(
  changes19.includes("{>>moved<<}First.") &&
    changes19.includes(String.raw`plain{++ \{++odd++\} \~\~\} x \~\> y++}`),
  'format "changes" marks a move and escapes delimiters',
  changes19,
);

await host.seed("ch16", [paragraph("q1", "One."), paragraph("q2", "Two.")]);
const c20 = chat("thread-20", "t20");
c20.request();
c20.record(await core.read({ ...file("ch16") } as never, c20.context()));
c20.request();
c20.record(
  await run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch16"),
        edits: [{ oldText: "One.", newText: "One more." }],
      } as never,
      c20.context(),
    ),
  ),
);
c20.request();
c20.record(
  await run(() =>
    core.write(
      {
        command: "edit",
        ...file("ch16"),
        edits: [{ oldText: "Two.", newText: "Two more." }],
      } as never,
      c20.context(),
    ),
  ),
);
const undo20a = await run(() =>
  core.write({ command: "undo", ...file("ch16") } as never, c20.context()),
);
const undo20b = await run(() =>
  core.write({ command: "undo", ...file("ch16") } as never, c20.context()),
);
check(
  texts(await host.live("ch16")).join("|") === "One.|Two." &&
    /e2/.test(text(undo20a)) &&
    /Took e1 out/.test(text(undo20b)) &&
    !/written over/.test(text(undo20b)),
  "a second undo takes back the edit before, not the one already taken back",
  { live: texts(await host.live("ch16")), first: text(undo20a), second: text(undo20b) },
);

const batchOriginal = [
  "“Wait,” Mara said — “not now.” Then ‘go’ turned into a sigh.",
  "A quiet hall.",
  "Last line.",
];
await host.seed(
  "batch",
  batchOriginal.map((body, i) => paragraph(`batch-${i}`, body)),
);
const batchChat = chat("thread-batch", "t-batch");
async function batch(raw: unknown, context = batchChat.context()) {
  batchChat.request();
  return batchChat.record(
    await run(() =>
      core.write(
        {
          ...toEditCommand(editToolInputSchema(numberedView.descriptions).parse(raw)),
          ...file("batch"),
        },
        context,
      ),
    ),
  );
}
const initialRecords = host.records.length;
const result = await batch({
  file_path: "batch",
  edits: JSON.stringify([
    { old_string: '"Wait,"', new_string: "“Stay,”" },
    { oldText: "'go'", newText: "‘run’" },
  ]),
});
const afterBatch = await host.live("batch");
check(
  !result.isError &&
    result.writeId === "e1" &&
    text(result).startsWith("Edited batch.md (2 edits, e1).") &&
    host.records.length === initialRecords + 1 &&
    afterBatch[0].attrs.id === "batch-0" &&
    afterBatch[0].textContent === "“Stay,” Mara said — “not now.” Then ‘run’ turned into a sigh.",
  "one receipt for a folded two-item edit in one paragraph, preserving untouched punctuation and block id",
  { result: text(result), live: texts(afterBatch) },
);
const batchUndo = await run(() =>
  core.write({ command: "undo", ...file("batch") }, batchChat.context()),
);
check(
  !batchUndo.isError &&
    JSON.stringify(texts(await host.live("batch"))) === JSON.stringify(batchOriginal),
  "one undo reverses the entire batch",
  text(batchUndo),
);

const recordsAfterUndo = host.records.length;
for (const [second, expected] of [
  ["Wait", "edits[0] and edits[1] overlap"],
  ["never here", "edits[1]: Could not find"],
] as const) {
  const rejected = await batch({
    path: "batch",
    edits: [
      { oldText: '"Wait,"', newText: "Gone" },
      { oldText: second, newText: "Changed" },
    ],
  });
  check(
    rejected.isError &&
      text(rejected).includes(expected) &&
      (second === "Wait" || text(rejected).includes("A quiet hall.")) &&
      host.records.length === recordsAfterUndo &&
      JSON.stringify(texts(await host.live("batch"))) === JSON.stringify(batchOriginal),
    "failed batch does not write or reserve a receipt",
    text(rejected),
  );
}

batchChat.record(await core.read(file("batch"), batchChat.context()));
const split = await batch({
  path: "batch",
  edits: { oldText: batchOriginal[1], newText: "First.\n\nSecond.\n\nThird." },
});
check(
  !split.isError &&
    JSON.stringify(texts(await host.live("batch"))) ===
      JSON.stringify([batchOriginal[0], "First.", "Second.", "Third.", batchOriginal[2]]),
  "the quoted paragraph is replaced by three blocks, leaving its neighbours alone",
  text(split),
);

const numbered = chat("thread-numbered", "t-numbered");
await host.seed(
  "numbered",
  Array.from({ length: 12 }, (_, i) => paragraph(`p${i + 1}`, `P${i + 1}`)),
);
numbered.request();
numbered.record(await core.read(file("numbered"), numbered.context()));
numbered.request();
const insertNumbered = async (inNumber: number, newText: string) =>
  numbered.record(
    await run(() =>
      core.write(
        {
          command: "edit",
          ...file("numbered"),
          edits: [{ in: String(inNumber), position: "after", newText }],
        },
        numbered.context(),
      ),
    ),
  );
const first = await insertNumbered(2, "A\n\nB");
const second = await insertNumbered(8, "C");
numbered.request();
const third = await insertNumbered(12, "D");
const numberedText = texts(await host.live("numbered"));
check(
  !first.isError &&
    !second.isError &&
    !third.isError &&
    text(first).includes("3+ shifted +2.") &&
    text(second).includes("3-8 shifted +2. 9+ shifted +3.") &&
    numberedText.join(" ") === "P1 P2 A B P3 P4 P5 P6 P7 P8 C P9 D P10 P11 P12",
  "sibling inserts use frozen numbers; the next response uses the echo's new numbers",
  { numberedText, first: text(first), second: text(second), third: text(third) },
);

await host.seed("numeric-sections", [
  schema.nodes.paragraph.create({ id: "heading1", level: 2 }, schema.text("1")),
  paragraph("body1", "First."),
  schema.nodes.paragraph.create({ id: "heading2", level: 2 }, schema.text("2")),
  paragraph("body2", "Second."),
]);
const section = { ...file("numeric-sections"), path: "numeric-sections.md#2" };
numbered.request();
const sectionBefore = await core.read(section, numbered.context());
const sectionEdit = await run(() =>
  core.write(
    {
      command: "edit",
      ...section,
      edits: [{ oldText: "Second.", newText: "Changed second." }],
    },
    numbered.context(),
  ),
);
const sectionAfter = await run(() =>
  core.write(
    {
      command: "edit",
      ...section,
      edits: [{ newText: "## 2\n\nReplaced section." }],
    },
    numbered.context(),
  ),
);
check(
  text(sectionBefore).includes("3: ## 2\n\n4: Second.") &&
    !text(sectionBefore).includes("First.") &&
    text(sectionEdit).includes("Changed second.") &&
    !sectionAfter.isError &&
    texts(await host.live("numeric-sections")).join(" ") === "1 First. 2 Replaced section.",
  "a numeric path fragment reads and edits the same heading, with or without oldText",
  { before: text(sectionBefore), edited: text(sectionEdit), replaced: text(sectionAfter) },
);

await host.seed(
  "partial",
  Array.from({ length: 50 }, (_, i) => paragraph(`p${i + 1}`, `P${i + 1}.`)),
);
numbered.request();
const page = numbered.record(
  await core.read({ ...file("partial"), in: [40, 100] }, numbered.context()),
);
await host.writerEdit("partial", (blocks) =>
  blocks.map((block, index) =>
    index < 42 ? paragraph(block.attrs.id, `Writer ${index + 1}.`) : block,
  ),
);
numbered.request();
const partial = await run(() =>
  core.write(
    {
      command: "edit",
      ...file("partial"),
      edits: [{ in: "50", oldText: "P50.", newText: "Ending." }],
    },
    numbered.context(),
  ),
);
check(
  text(page).startsWith("Read partial.md (blocks 40-50 of 50).") &&
    text(partial).includes("Ending.") &&
    text(partial).split("\n").at(-1) === "user changed 40-42.",
  "paging clamps the end and notices name only concurrently changed paragraphs shown in full",
  { page: text(page), edit: text(partial) },
);

await host.close();
process.stdout.write(`ok: ${checks} checks\n`);
