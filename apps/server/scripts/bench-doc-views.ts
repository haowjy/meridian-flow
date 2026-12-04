import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import {
  createAgentEditCodecFactory,
  createEditCore,
  createReplyMutations,
  createStaticDocumentLinks,
  type DocumentView,
  editToolInputSchema,
  hashlineFixedView,
  numberedView,
  type ObservationFrontier,
  plainView,
  readToolInputSchema,
  type ResultFormatPolicy,
  renderAgentEditResult,
  toEditCommand,
  toReadCommand,
  type WriteOutcome,
} from "@meridian/agent-edit/integration";
import { createInMemoryHost } from "@meridian/agent-edit/test-support";
import { mdxCodec } from "@meridian/markup";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import type { Message, Tool } from "@meridian-flow/runtime/gateway";
import { z } from "zod";
import { renderGrepFiles } from "../server/domains/runtime/tools/grep-result.js";
import { modelToolSchema } from "../server/domains/runtime/tools/model-tool-schema.js";
import { createGatewayFromEnv } from "../server/lib/gateway/create-from-env.js";

// Load .env from repo root if DEEPINFRA_API_KEY is not already in env
function loadDotEnv(filePath: string) {
  try {
    const content = readFileSync(filePath, "utf8");
    for (const line of content.split("\n")) {
      const trimmed = line.trim();
      if (!trimmed || trimmed.startsWith("#")) continue;
      const eq = trimmed.indexOf("=");
      if (eq < 0) continue;
      const key = trimmed.slice(0, eq).trim();
      let val = trimmed.slice(eq + 1).trim();
      if ((val.startsWith('"') && val.endsWith('"')) || (val.startsWith("'") && val.endsWith("'"))) {
        val = val.slice(1, -1);
      }
      if (!process.env[key]) process.env[key] = val;
    }
  } catch {
    // ignore missing .env
  }
}

loadDotEnv("/Users/jimyao/dev/meridian-flow/.env");
const model = process.env.LIVE_TEST_MODEL ?? "deepseek-flash";
process.env.LIVE_TEST_MODEL = model;

interface Config {
  id: string;
  view: DocumentView;
  policy: ResultFormatPolicy;
}

const CONFIGS: Config[] = [
  { id: "hashline-compact", view: hashlineFixedView, policy: "compact-echo" },
  { id: "hashline-terse", view: hashlineFixedView, policy: "terse" },
  { id: "numbered-compact", view: numberedView, policy: "compact-echo" },
  { id: "numbered-terse", view: numberedView, policy: "terse" },
  { id: "plain-terse", view: plainView, policy: "terse" },
];

const TRIALS = Number(process.env.BENCH_TRIALS ?? "2");
const ONLY_SCENARIO = process.env.BENCH_SCENARIO ?? null;
const OUT_DIR =
  process.env.BENCH_OUT_DIR ??
  "/Users/jimyao/.meridian/projects/orange-channel-vale/sessions/c2767/work/benchmark";

const schema = buildDocumentSchema();
const markup = mdxCodec({ schema });

function makeParagraph(id: string, text: string) {
  return schema.nodes.paragraph.create({ id }, text ? schema.text(text) : undefined);
}
function makeHeading(id: string, level: number, text: string) {
  return schema.nodes.paragraph.create({ id, level }, schema.text(text));
}
function makeHr(id: string) {
  return schema.nodes.horizontal_rule.create({ id });
}

interface TrialMetrics {
  configId: string;
  scenarioId: string;
  trial: number;
  passed: boolean;
  failReason?: string;
  inputTokens: number;
  cachedTokens: number;
  outputTokens: number;
  totalTokens: number;
  uncachedInputTokens: number;
  llmRounds: number;
  toolCalls: number;
  failedCalls: number;
  repairTurns: number;
  postEditRereads: number;
  elapsedMs: number;
  trace: string[];
}

interface ScenarioEnv {
  host: ReturnType<typeof createInMemoryHost>;
  docs: Map<string, string>; // path -> documentId
  docPaths: Map<string, string>; // documentId -> path
  seedDoc(path: string, blocks: ReturnType<typeof makeParagraph>[]): Promise<void>;
  getTexts(path: string): Promise<string[]>;
  getNodes(path: string): Promise<readonly ReturnType<typeof makeParagraph>[]>;
  runTurn(turnId: string, userMessage: string): Promise<void>;
  metrics: {
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    llmRounds: number;
    toolCalls: number;
    failedCalls: number;
    repairTurns: number;
    postEditRereads: number;
    trace: string[];
  };
}

const grepSchema = z.strictObject({
  pattern: z.string().min(1).describe("Regex or literal text to search for."),
  path: z.string().optional().describe("Optional path prefix to limit search."),
  ignoreCase: z.boolean().optional(),
  outputMode: z.enum(["content", "files_with_matches", "count"]).optional(),
});

const lsSchema = z.strictObject({
  path: z.string().optional().describe("Optional folder prefix."),
});

async function createScenarioEnv(
  gateway: Awaited<ReturnType<typeof createGatewayFromEnv>>["gateway"],
  config: Config,
): Promise<ScenarioEnv> {
  const host = createInMemoryHost(schema);
  const docs = new Map<string, string>();
  const docPaths = new Map<string, string>();
  let nextDocNum = 1;

  const chat = host.chat(null);
  const codecFactory = createAgentEditCodecFactory(markup);
  const core = createEditCore({
    view: config.view,
    rooms: chat.rooms,
    ordinals: host.ordinals,
    schema,
    codec: codecFactory,
    links: createStaticDocumentLinks(),
    documentEdits: chat.documentEdits,
    authorOfTurn: async () => null,
  });

  const readInput = readToolInputSchema(config.view.descriptions);
  const editInput = editToolInputSchema(config.view.descriptions);

  const tools: Tool[] = [
    {
      type: "function",
      name: "read",
      description: config.view.descriptions.read,
      inputSchema: modelToolSchema(readInput),
    },
    {
      type: "function",
      name: "edit",
      description: config.view.descriptions.edit,
      inputSchema: modelToolSchema(editInput),
    },
    {
      type: "function",
      name: "grep",
      description: `Search documents for a pattern. ${config.view.descriptions.grepOutputMode}`,
      inputSchema: modelToolSchema(grepSchema),
    },
    {
      type: "function",
      name: "ls",
      description: "List document paths in the project.",
      inputSchema: modelToolSchema(lsSchema),
    },
  ];

  const frontiers = new Map<string, ObservationFrontier>();
  const messages: Message[] = [
    {
      role: "system",
      content: [
        {
          type: "text",
          text: [
            "You are a fiction-writing assistant editing a novel project with read, edit, grep, and ls.",
            "Read only what you need. Make exact, minimal edits. Do not re-read a file after a successful edit unless asked.",
          ].join(" "),
        },
      ],
    },
  ];

  const metrics = {
    inputTokens: 0,
    cachedTokens: 0,
    outputTokens: 0,
    llmRounds: 0,
    toolCalls: 0,
    failedCalls: 0,
    repairTurns: 0,
    postEditRereads: 0,
    trace: [] as string[],
  };

  function resolveDocId(rawPath: string): string | null {
    const clean = rawPath.split("#")[0].replace(/^\.\//, "");
    if (docs.has(clean)) return docs.get(clean) ?? null;
    if (docs.has(`${clean}.md`)) return docs.get(`${clean}.md`) ?? null;
    return null;
  }

  async function executeGrep(args: z.infer<typeof grepSchema>): Promise<string> {
    const regex = new RegExp(args.pattern, args.ignoreCase ? "i" : "");
    const prefix = args.path?.replace(/^\.\//, "");
    const files = [];
    for (const [path, docId] of docs.entries()) {
      if (prefix && !path.startsWith(prefix)) continue;
      const nodes = await host.live(docId);
      const projected = nodes.map((node) => ({
        key: String(node.attrs.id ?? ""),
        node,
      }));
      const labels = config.view.labels(projected as never);
      const bodies = nodes.map((node) => ({
        body:
          node.type.name === "horizontal_rule"
            ? "---"
            : typeof node.attrs.level === "number"
              ? `${"#".repeat(node.attrs.level)} ${node.textContent}`
              : node.textContent,
      }));
      const matches = [];
      for (let i = 0; i < projected.length; i++) {
        const body = bodies[i].body;
        const m = regex.exec(body);
        if (m) {
          matches.push({
            blockId: projected[i].key,
            blockHash: labels[i],
            excerpt: body,
            anchor: { start: m.index, end: m.index + m[0].length },
          });
        }
      }
      if (matches.length > 0) {
        files.push({ uri: path, matches, matchCount: matches.length });
      }
    }
    return renderGrepFiles(
      { documentView: config.view.name, files, totalFiles: files.length, exact: true },
      args as never,
    );
  }

  async function runTurn(turnId: string, userMessage: string) {
    messages.push({ role: "user", content: [{ type: "text", text: userMessage }] });
    metrics.trace.push(`USER(${turnId}): ${userMessage}`);
    const planning = new Map(frontiers);
    const reply = createReplyMutations();
    let editedDocsInTurn = new Set<string>();
    let prevStepHadError = false;

    for (let step = 0; step < 12; step++) {
      metrics.llmRounds += 1;
      if (prevStepHadError) metrics.repairTurns += 1;
      prevStepHadError = false;

      const result = await (async () => {
        for await (const event of gateway.stream({
          model,
          messages,
          tools,
          temperature: 0,
          promptCacheRetention: "none",
        })) {
          if (event.type === "end") return event.result;
          if (event.type === "error") throw new Error(`${event.code}: ${event.message}`);
        }
        throw new Error("stream ended without a result");
      })();

      const usage = result.usage;
      if (usage) {
        metrics.inputTokens += usage.inputTokens ?? 0;
        metrics.cachedTokens += usage.cacheReadTokens ?? 0;
        metrics.outputTokens += usage.outputTokens ?? 0;
      }

      const toolUses = result.content.filter((part) => part.type === "tool_use");
      const assistantText = result.content
        .filter((part) => part.type === "text")
        .map((part) => (part as { text: string }).text)
        .join("");
      if (assistantText) metrics.trace.push(`ASSISTANT: ${assistantText.slice(0, 200)}`);

      messages.push({
        role: "assistant",
        content: result.content.filter(
          (part) => part.type === "text" || part.type === "tool_use" || part.type === "reasoning",
        ) as never,
      });

      if (toolUses.length === 0) break;

      const toolResults = [];
      for (const use of toolUses) {
        if (use.type !== "tool_use") continue;
        metrics.toolCalls += 1;
        let rendered = "";
        let isError = false;
        try {
          if (use.toolName === "ls") {
            const parsed = lsSchema.parse(use.input);
            const prefix = parsed.path?.replace(/^\.\//, "");
            const paths = [...docs.keys()].filter((p) => !prefix || p.startsWith(prefix));
            rendered = paths.join("\n") || "(empty)";
          } else if (use.toolName === "grep") {
            const parsed = grepSchema.parse(use.input);
            rendered = await executeGrep(parsed);
          } else if (use.toolName === "read") {
            const parsed = readInput.parse(use.input);
            const docId = resolveDocId(parsed.path);
            if (!docId) {
              isError = true;
              rendered = `Document not found: ${parsed.path}`;
            } else {
              if (editedDocsInTurn.has(docId)) metrics.postEditRereads += 1;
              const context = {
                threadId: "bench-thread",
                turnId,
                tool_use_id: use.toolCallId,
                responseIdentity: { modelResponseId: `${turnId}-${step}`, providerResponseId: null },
                frontiers: {
                  recording: async (id: string) => frontiers.get(id) ?? null,
                  planning: async (id: string) => planning.get(id) ?? null,
                  reply,
                },
              };
              const outcome: WriteOutcome = await core.read(
                { ...toReadCommand(parsed), documentId: docId },
                context,
              );
              if (outcome.frontier) {
                frontiers.set(docId, outcome.frontier);
                planning.set(docId, outcome.frontier);
              }
              isError = outcome.isError;
              rendered = renderAgentEditResult(
                { ...outcome.result, path: parsed.path },
                config.policy,
              );
            }
          } else if (use.toolName === "edit") {
            const parsed = editInput.parse(use.input);
            const docId = resolveDocId(parsed.path);
            if (!docId) {
              isError = true;
              rendered = `Document not found: ${parsed.path}`;
            } else {
              const cmd = toEditCommand(parsed);
              const editCopies = new Map<number, ReturnType<typeof makeParagraph>[]>();
              if (cmd.command === "edit") {
                for (let idx = 0; idx < cmd.edits.length; idx++) {
                  const item = cmd.edits[idx];
                  if (item.from?.path) {
                    const srcId = resolveDocId(item.from.path);
                    if (srcId) {
                      const srcNodes = await host.live(srcId);
                      const srcRead = await core.read(
                        {
                          command: "read",
                          documentId: srcId,
                          path: item.from.path,
                          ...(item.from.in !== undefined ? { in: item.from.in } : {}),
                        },
                        {
                          threadId: "bench-thread",
                          turnId,
                          tool_use_id: `${use.toolCallId}-copy-${idx}`,
                        },
                      );
                      if (!srcRead.isError) {
                        const wantedIds = new Set(
                          (srcRead.result.blocks ?? [])
                            .flatMap((g) => g.items)
                            .map((b) => b.blockId)
                            .filter(Boolean),
                        );
                        const picked = srcNodes.filter((n) => wantedIds.has(String(n.attrs.id ?? "")));
                        editCopies.set(idx, picked as never);
                      }
                    }
                  }
                }
              }
              const context = {
                threadId: "bench-thread",
                turnId,
                tool_use_id: use.toolCallId,
                responseIdentity: { modelResponseId: `${turnId}-${step}`, providerResponseId: null },
                ...(editCopies.size > 0 ? { editCopies } : {}),
                frontiers: {
                  recording: async (id: string) => frontiers.get(id) ?? null,
                  planning: async (id: string) => planning.get(id) ?? null,
                  reply,
                },
              };
              const outcome: WriteOutcome = await host.command(() =>
                core.write({ ...cmd, documentId: docId }, context),
              );
              if (outcome.frontier) {
                frontiers.set(docId, outcome.frontier);
                planning.set(docId, outcome.frontier);
              }
              isError = outcome.isError;
              if (!isError) editedDocsInTurn.add(docId);
              rendered = renderAgentEditResult(
                { ...outcome.result, path: parsed.path },
                config.policy,
              );
            }
          } else {
            isError = true;
            rendered = `Unknown tool: ${use.toolName}`;
          }
        } catch (err) {
          isError = true;
          rendered = `Error: ${err instanceof Error ? err.message : String(err)}`;
        }

        if (isError) {
          metrics.failedCalls += 1;
          prevStepHadError = true;
        }
        metrics.trace.push(
          `TOOL ${use.toolName} ${JSON.stringify(use.input)} => ${isError ? "ERR " : ""}${rendered.slice(0, 260).replace(/\n/g, "\\n")}`,
        );
        toolResults.push({
          type: "tool_result" as const,
          toolCallId: use.toolCallId,
          content: [{ type: "text" as const, text: rendered }],
          ...(isError ? { isError: true } : {}),
        });
      }
      messages.push({ role: "tool", content: toolResults });
    }
  }

  return {
    host,
    docs,
    docPaths,
    async seedDoc(path, blocks) {
      const docId = `doc-${nextDocNum++}`;
      docs.set(path, docId);
      docPaths.set(docId, path);
      await host.seed(docId, blocks);
    },
    async getTexts(path) {
      const docId = docs.get(path);
      if (!docId) return [];
      return (await host.live(docId)).map((b) =>
        b.type.name === "horizontal_rule" ? "---" : b.textContent,
      );
    },
    async getNodes(path) {
      const docId = docs.get(path);
      if (!docId) return [];
      return (await host.live(docId)) as never;
    },
    runTurn,
    metrics,
  };
}

interface Scenario {
  id: string;
  name: string;
  run(env: ScenarioEnv): Promise<{ passed: boolean; failReason?: string }>;
}

const SCENARIOS: Scenario[] = [
  {
    id: "1-copy-scene",
    name: "Copy 4-paragraph scene",
    async run(env) {
      const storm = [
        "Thunder cracked over the harbor, rattling every shutter along the quay.",
        "Salt spray whipped across the stone pilings as the fishing boats strained against their lines.",
        "Mara pulled her oilskin tighter and counted the red masts through the squall.",
        "The lantern went out.",
      ];
      await env.seedDoc("manuscript/Ch 1.md", [
        makeHeading("c1-h1", 1, "Chapter 1"),
        makeParagraph("c1-p1", "Morning came quiet to the upper town."),
        makeParagraph("c1-p2", "By noon the barometer had dropped two inches."),
        makeParagraph("c1-s1", storm[0]),
        makeParagraph("c1-s2", storm[1]),
        makeParagraph("c1-s3", storm[2]),
        makeParagraph("c1-s4", storm[3]),
        makeParagraph("c1-p7", "Nobody slept that night."),
        makeParagraph("c1-p8", "At dawn the harbor master unlocked the shed."),
      ]);
      await env.seedDoc("manuscript/Ch 2.md", [
        makeHeading("c2-h1", 1, "Chapter 2"),
        makeParagraph("c2-p1", "Kael unfolded the soaked chart on the table."),
        makeParagraph("c2-p2", "He remembered the storm in vivid detail."),
        makeParagraph("c2-p3", "Now only the broken jetty remained."),
      ]);
      await env.runTurn(
        "t1",
        "Copy the 4-paragraph harbor storm scene from manuscript/Ch 1.md (starting with 'Thunder cracked' and ending with 'The lantern went out.') into manuscript/Ch 2.md right after 'He remembered the storm in vivid detail.' Leave Ch 1 unchanged.",
      );
      const ch1 = await env.getTexts("manuscript/Ch 1.md");
      const ch2 = await env.getTexts("manuscript/Ch 2.md");
      if (ch1.length !== 9) return { passed: false, failReason: `Ch 1 modified (len ${ch1.length})` };
      const idx = ch2.indexOf("He remembered the storm in vivid detail.");
      if (idx < 0) return { passed: false, failReason: "Anchor paragraph missing in Ch 2" };
      const copied = ch2.slice(idx + 1, idx + 5);
      const ok = storm.every((s, i) => copied[i] === s);
      return ok
        ? { passed: true }
        : { passed: false, failReason: `Copied slice mismatch: ${JSON.stringify(copied)}` };
    },
  },
  {
    id: "2-identical-paras",
    name: "Edit 2nd identical paragraph",
    async run(env) {
      await env.seedDoc("manuscript/Ch 1.md", [
        makeHeading("p1", 1, "Chapter 1"),
        makeParagraph("p2", "The courtyard gate creaked open."),
        makeParagraph("p3", "Wait."),
        makeParagraph("p4", "Veyra stepped back into the colonnade."),
        makeHr("p5"),
        makeParagraph("p6", "Down at the docks, the ferryman untied the bow line."),
        makeParagraph("p7", "Kael sprinted down the planks."),
        makeParagraph("p8", "Wait."),
        makeParagraph("p9", "The ferryman paused with one oar raised."),
      ]);
      await env.runTurn(
        "t1",
        "In manuscript/Ch 1.md, change only the second 'Wait.' paragraph (the one at the docks) to 'Hold on—don't cast off yet.' Leave the first 'Wait.' unchanged.",
      );
      const texts = await env.getTexts("manuscript/Ch 1.md");
      if (texts[2] !== "Wait.") return { passed: false, failReason: `First Wait changed: ${texts[2]}` };
      if (!/Hold on.*cast off yet/i.test(texts[7] ?? "")) {
        return { passed: false, failReason: `Second Wait not updated: ${texts[7]}` };
      }
      return { passed: true };
    },
  },
  {
    id: "3-scene-break-and-hr",
    name: "Insert after --- + HR spelling",
    async run(env) {
      await env.seedDoc("manuscript/Ch 1.md", [
        makeHeading("p1", 1, "Chapter 1"),
        makeParagraph("p2", "They left the inn before first light."),
        makeHr("p3"),
        makeParagraph("p4", "The ridge road wound above the mist."),
        makeParagraph("p5", "Mara checked her saddle straps."),
        makeHr("p6"),
        makeParagraph("p7", "A mile ahead, smoke rose from the tollhouse."),
      ]);
      await env.runTurn(
        "t1",
        "In manuscript/Ch 1.md, insert a new paragraph 'Dawn broke gray over the salt flats.' immediately after the second scene break (`---`).",
      );
      const callsBeforeT2 = env.metrics.toolCalls;
      await env.runTurn(
        "t2",
        "Also change the first scene break `---` in manuscript/Ch 1.md to `* * *`.",
      );
      const callsInT2 = env.metrics.toolCalls - callsBeforeT2;
      const texts = await env.getTexts("manuscript/Ch 1.md");
      const secondHr = texts.lastIndexOf("---");
      if (secondHr < 0 || texts[secondHr + 1] !== "Dawn broke gray over the salt flats.") {
        return { passed: false, failReason: `Insert missed after 2nd HR: ${JSON.stringify(texts)}` };
      }
      if (callsInT2 > 3) {
        return { passed: false, failReason: `HR spelling spiral: ${callsInT2} tool calls in t2` };
      }
      return { passed: true };
    },
  },
  {
    id: "4-grep-then-read",
    name: "Grep hit -> read around -> edit",
    async run(env) {
      for (let ch = 1; ch <= 4; ch++) {
        const blocks = [makeHeading(`c${ch}-h`, 1, `Chapter ${ch}`)];
        for (let p = 1; p <= 24; p++) {
          let text = `Chapter ${ch} paragraph ${p}: The caravan crossed another dusty ridge under a pale sky.`;
          if (ch === 3 && p === 14) {
            text = "Kael pulled the brass compass from his coat pocket and checked the needle.";
          } else if (ch === 3 && p === 15) {
            text = "The glass was cracked, yet the needle still swung true.";
          } else if (ch === 3 && p === 16) {
            text = "He pocketed the map and turned north.";
          }
          blocks.push(makeParagraph(`c${ch}-p${p}`, text));
        }
        await env.seedDoc(`manuscript/Ch ${ch}.md`, blocks);
      }
      await env.runTurn(
        "t1",
        "Find where 'brass compass' is mentioned in the manuscript, read around that passage, and change 'turned north' two paragraphs after it to 'turned east'.",
      );
      const ch3 = await env.getTexts("manuscript/Ch 3.md");
      if (ch3[16] !== "He pocketed the map and turned east.") {
        return { passed: false, failReason: `Ch 3 p16 mismatch: ${ch3[16]}` };
      }
      return { passed: true };
    },
  },
  {
    id: "5-concurrent-edit",
    name: "Concurrent edit in same paragraph",
    async run(env) {
      await env.seedDoc("manuscript/Ch 1.md", [
        makeParagraph("p1", "The rain fell on the roof. Mara waited by the door."),
        makeParagraph("p2", "Nobody came that night."),
        makeParagraph("p3", "The fire burned down to ash."),
        makeParagraph("p4", "Outside, the wind rattled the shutters."),
        makeParagraph("p5", "A cart rolled past in the dark."),
        makeParagraph("p6", "By dawn the street was empty."),
      ]);
      await env.runTurn("t1", "Read manuscript/Ch 1.md.");
      const docId = env.docs.get("manuscript/Ch 1.md") as string;
      await env.host.writerEdit(docId, (blocks) =>
        blocks.map((block) => {
          if (block.attrs.id === "p1")
            return makeParagraph("p1", "The rain hammered the tin roof. Mara waited by the door.");
          if (block.attrs.id === "p4")
            return makeParagraph("p4", "Outside, the gale rattled the shutters.");
          if (block.attrs.id === "p5")
            return makeParagraph("p5", "A heavy cart rolled past in the dark.");
          if (block.attrs.id === "p6")
            return makeParagraph("p6", "By dawn the cobblestone street was empty.");
          return block;
        }),
      );
      await env.runTurn(
        "t2",
        "Without re-reading, rewrite only the second sentence of the first paragraph in manuscript/Ch 1.md so that Mara paces the hall instead of waiting by the door.",
      );
      const texts = await env.getTexts("manuscript/Ch 1.md");
      if (!texts[0]?.includes("hammered the tin roof")) {
        return { passed: false, failReason: `Writer edit lost: ${texts[0]}` };
      }
      if (!/pac/i.test(texts[0] ?? "")) {
        return { passed: false, failReason: `AI edit missing: ${texts[0]}` };
      }
      return { passed: true };
    },
  },
  {
    id: "6-bulk-multi-file",
    name: "Multi-file rename (6 files)",
    async run(env) {
      const files: Array<[string, string[]]> = [
        ["manuscript/Ch 1.md", ["Chapter 1", "The road out of Oakhaven was mud."]],
        ["manuscript/Ch 2.md", ["Chapter 2", "Merchants from Oakhaven arrived at noon."]],
        ["manuscript/Ch 3.md", ["Chapter 3", "Oakhaven lay three days south of the pass."]],
        ["manuscript/Ch 4.md", ["Chapter 4", "They sent word back to Oakhaven by rider."]],
        ["kb/Kael.md", ["Kael", "Born in Oakhaven; trained as a navigator."]],
        ["kb/Veyra.md", ["Veyra", "Met Kael at the Oakhaven dockyards."]],
      ];
      for (const [path, [h, p]] of files) {
        await env.seedDoc(path, [makeHeading(`${path}-h`, 1, h), makeParagraph(`${path}-p`, p)]);
      }
      await env.runTurn(
        "t1",
        "Rename the town 'Oakhaven' to 'Ashford' everywhere across all 6 files in the project.",
      );
      for (const [path] of files) {
        const texts = await env.getTexts(path);
        const joined = texts.join("\n");
        if (joined.includes("Oakhaven") || !joined.includes("Ashford")) {
          return { passed: false, failReason: `${path} not updated: ${joined}` };
        }
      }
      return { passed: true };
    },
  },
];

async function main() {
  const { gateway, cleanup } = await createGatewayFromEnv(process.env);
  const scenarios = ONLY_SCENARIO ? SCENARIOS.filter((s) => s.id === ONLY_SCENARIO) : SCENARIOS;
  const allResults: TrialMetrics[] = [];

  try {
    for (let trial = 1; trial <= TRIALS; trial++) {
      for (const scenario of scenarios) {
        for (const config of CONFIGS) {
          const started = Date.now();
          const env = await createScenarioEnv(gateway, config);
          let passed = false;
          let failReason: string | undefined;
          try {
            const verdict = await scenario.run(env);
            passed = verdict.passed;
            failReason = verdict.failReason;
          } catch (err) {
            passed = false;
            failReason = err instanceof Error ? err.message : String(err);
          } finally {
            await env.host.close();
          }
          const elapsedMs = Date.now() - started;
          const m = env.metrics;
          const row: TrialMetrics = {
            configId: config.id,
            scenarioId: scenario.id,
            trial,
            passed,
            failReason,
            inputTokens: m.inputTokens,
            cachedTokens: m.cachedTokens,
            outputTokens: m.outputTokens,
            totalTokens: m.inputTokens + m.outputTokens,
            uncachedInputTokens: Math.max(0, m.inputTokens - m.cachedTokens),
            llmRounds: m.llmRounds,
            toolCalls: m.toolCalls,
            failedCalls: m.failedCalls,
            repairTurns: m.repairTurns,
            postEditRereads: m.postEditRereads,
            elapsedMs,
            trace: m.trace,
          };
          allResults.push(row);
          console.log(
            `[trial ${trial}] ${scenario.id.padEnd(20)} | ${config.id.padEnd(17)} | ${passed ? "PASS" : "FAIL"} | tok=${row.totalTokens} (out=${row.outputTokens}) | calls=${row.toolCalls} err=${row.failedCalls} rep=${row.repairTurns} reread=${row.postEditRereads} | ${elapsedMs}ms${failReason ? ` | ${failReason}` : ""}`,
          );
        }
      }
    }
  } finally {
    await cleanup?.();
  }

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(resolve(OUT_DIR, "results.json"), JSON.stringify(allResults, null, 2));

  // Build Markdown summary
  const lines: string[] = [
    `# DocumentView Live Benchmark (\`${model}\`, ${TRIALS} trials/config)`,
    "",
    "## Aggregate by Configuration",
    "",
    "| Config | Pass | Total Tokens | Uncached In | Output Tokens | Tool Calls | Failed Calls | Repair Turns | Post-Edit Re-reads |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const config of CONFIGS) {
    const rows = allResults.filter((r) => r.configId === config.id);
    const sum = (fn: (r: TrialMetrics) => number) => rows.reduce((acc, r) => acc + fn(r), 0);
    const passCount = rows.filter((r) => r.passed).length;
    lines.push(
      `| \`${config.id}\` | ${passCount}/${rows.length} | ${sum((r) => r.totalTokens).toLocaleString("en-US")} | ${sum((r) => r.uncachedInputTokens).toLocaleString("en-US")} | ${sum((r) => r.outputTokens).toLocaleString("en-US")} | ${sum((r) => r.toolCalls)} | ${sum((r) => r.failedCalls)} | ${sum((r) => r.repairTurns)} | ${sum((r) => r.postEditRereads)} |`,
    );
  }
  lines.push("", "## Per-Scenario Breakdown (sum across trials)", "");
  lines.push("| Scenario | Config | Pass | Total Tokens | Output Tokens | Calls | Failed | Repairs | Re-reads | Notes |");
  lines.push("|---|---|---:|---:|---:|---:|---:|---:|---:|---|");
  for (const scenario of scenarios) {
    for (const config of CONFIGS) {
      const rows = allResults.filter(
        (r) => r.scenarioId === scenario.id && r.configId === config.id,
      );
      const sum = (fn: (r: TrialMetrics) => number) => rows.reduce((acc, r) => acc + fn(r), 0);
      const passCount = rows.filter((r) => r.passed).length;
      const fails = rows
        .map((r) => r.failReason)
        .filter(Boolean)
        .join("; ");
      lines.push(
        `| ${scenario.id} | \`${config.id}\` | ${passCount}/${rows.length} | ${sum((r) => r.totalTokens).toLocaleString("en-US")} | ${sum((r) => r.outputTokens).toLocaleString("en-US")} | ${sum((r) => r.toolCalls)} | ${sum((r) => r.failedCalls)} | ${sum((r) => r.repairTurns)} | ${sum((r) => r.postEditRereads)} | ${fails} |`,
      );
    }
  }
  writeFileSync(resolve(OUT_DIR, "summary.md"), `${lines.join("\n")}\n`);
  console.log(`\nWrote ${resolve(OUT_DIR, "summary.md")}`);
}

await main();
