import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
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
  useLabelSnapshot: boolean;
}

const CONFIGS: Config[] = [
  { id: "numbered-terse", view: numberedView, policy: "terse", useLabelSnapshot: true },
  { id: "numbered-compact", view: numberedView, policy: "compact-echo", useLabelSnapshot: true },
  { id: "hashline-compact", view: hashlineFixedView, policy: "compact-echo", useLabelSnapshot: false },
  { id: "plain-terse", view: plainView, policy: "terse", useLabelSnapshot: true },
];

const TRIALS = Number(process.env.BENCH_TRIALS ?? "3");
const ONLY_SCENARIO = process.env.BENCH_SCENARIO ?? null;
const OUT_DIR =
  process.env.BENCH_OUT_DIR ??
  "/Users/jimyao/.meridian/projects/orange-channel-vale/sessions/c2767/work/benchmark-stress";

const schema = buildDocumentSchema();
const markup = mdxCodec({ schema });

function makeParagraph(id: string, text: string) {
  return schema.nodes.paragraph.create({ id }, text ? schema.text(text) : undefined);
}
function makeHeading(id: string, level: number, text: string) {
  return schema.nodes.paragraph.create({ id, level }, schema.text(text));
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
  verifyRereads: number;
  irrelevantReads: number;
  elapsedMs: number;
  trace: string[];
}

interface TurnOptions {
  /** Block IDs the writer changed that are IRRELEVANT to this turn's ask (reading them counts as overthinking). */
  irrelevantBlockIds?: ReadonlySet<string>;
}

interface ScenarioEnv {
  host: ReturnType<typeof createInMemoryHost>;
  docs: Map<string, string>;
  seedDoc(path: string, blocks: ReturnType<typeof makeParagraph>[]): Promise<void>;
  getTexts(path: string): Promise<string[]>;
  getNodes(path: string): Promise<ReturnType<typeof makeParagraph>[]>;
  writerEdit(
    path: string,
    fn: (blocks: ReturnType<typeof makeParagraph>[]) => ReturnType<typeof makeParagraph>[],
  ): Promise<void>;
  runTurn(turnId: string, userMessage: string, opts?: TurnOptions): Promise<void>;
  metrics: {
    inputTokens: number;
    cachedTokens: number;
    outputTokens: number;
    llmRounds: number;
    toolCalls: number;
    failedCalls: number;
    repairTurns: number;
    verifyRereads: number;
    irrelevantReads: number;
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
  // B1: Label snapshot per document (ordered block IDs at last numbered display)
  const labelSnapshots = new Map<string, string[]>();
  // B3: Per-paragraph Seen map (block IDs shown in full)
  const seenBlockIds = new Map<string, Set<string>>();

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
    verifyRereads: 0,
    irrelevantReads: 0,
    trace: [] as string[],
  };

  function resolveDocId(rawPath: string): string | null {
    const clean = rawPath.split("#")[0].replace(/^\.\//, "");
    if (docs.has(clean)) return docs.get(clean) ?? null;
    if (docs.has(`${clean}.md`)) return docs.get(`${clean}.md`) ?? null;
    return null;
  }

  async function currentBlockIds(docId: string): Promise<string[]> {
    const nodes = await host.live(docId);
    return nodes.map((n) => String(n.attrs.id ?? ""));
  }

  function recordSeen(docId: string, outcome: WriteOutcome) {
    const set = seenBlockIds.get(docId) ?? new Set<string>();
    for (const group of outcome.result.blocks ?? []) {
      if (group.extent !== "full") continue;
      for (const item of group.items) {
        if (item.blockId) set.add(item.blockId);
      }
    }
    seenBlockIds.set(docId, set);
  }

  // B1: Map numeric selector from label snapshot -> block IDs -> current 1-based positions
  async function mapSelectorThroughSnapshot(
    docId: string,
    selector: unknown,
    snapshotIds: readonly string[] | undefined,
  ): Promise<unknown> {
    if (!config.useLabelSnapshot || !snapshotIds || selector === undefined) return selector;
    const liveIds = await currentBlockIds(docId);
    const livePos = new Map(liveIds.map((id, idx) => [id, idx + 1]));

    const mapOne = (val: unknown): number | null => {
      const n =
        typeof val === "number"
          ? val
          : typeof val === "string" && /^\d+$/.test(val.trim())
            ? Number.parseInt(val.trim(), 10)
            : null;
      if (n === null || n < 1 || n > snapshotIds.length) return null;
      const targetId = snapshotIds[n - 1];
      return livePos.get(targetId) ?? null;
    };

    if (typeof selector === "number" || (typeof selector === "string" && /^\d+$/.test(selector.trim()))) {
      const mapped = mapOne(selector);
      return mapped !== null ? mapped : selector;
    }
    if (Array.isArray(selector) && selector.length === 2) {
      const a = mapOne(selector[0]);
      const b = mapOne(selector[1]);
      if (a !== null && b !== null && a <= b) return [a, b];
    }
    return selector;
  }

  // B3: Filter concurrent notices to only blocks that were actually seen in full
  function filterConcurrentBySeen(
    docId: string,
    outcome: WriteOutcome,
    liveIds: readonly string[],
    snapshotIds: readonly string[] | undefined,
  ): WriteOutcome["result"] {
    const res = outcome.result;
    if (!res.concurrent) return res;
    const seen = seenBlockIds.get(docId);
    if (!seen || seen.size === 0) return { ...res, concurrent: undefined };

    // Build label -> blockId map for current and snapshot
    const labelToId = new Map<string, string>();
    if (config.view.name === "numbered" || config.view.name === "plain") {
      liveIds.forEach((id, idx) => labelToId.set(String(idx + 1), id));
      snapshotIds?.forEach((id, idx) => {
        if (!labelToId.has(String(idx + 1))) labelToId.set(String(idx + 1), id);
      });
    } else {
      // For hashline, compute labels for liveIds
      const projected = liveIds.map((key) => ({ key }));
      const labels = config.view.labels(projected as never);
      liveIds.forEach((id, idx) => labelToId.set(labels[idx], id));
    }

    const keepLabel = (label: string) => {
      const id = labelToId.get(label);
      return id === undefined ? true : seen.has(id);
    };

    const groups = res.concurrent.groups
      .map((g) => ({
        ...g,
        ...(g.changed ? { changed: g.changed.filter(keepLabel) } : {}),
        ...(g.removed ? { removed: g.removed.filter(keepLabel) } : {}),
        ...(g.overwritten ? { overwritten: g.overwritten.filter(keepLabel) } : {}),
      }))
      .filter(
        (g) =>
          (g.changed?.length ?? 0) > 0 ||
          (g.removed?.length ?? 0) > 0 ||
          (g.overwritten?.length ?? 0) > 0,
      );
    return groups.length > 0 ? { ...res, concurrent: { groups } } : { ...res, concurrent: undefined };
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
        // If grep is the first sight of this file, seed its label snapshot
        if (config.useLabelSnapshot && !labelSnapshots.has(docId)) {
          labelSnapshots.set(docId, projected.map((p) => p.key));
        }
      }
    }
    return renderGrepFiles(
      { documentView: config.view.name, files, totalFiles: files.length, exact: true },
      args as never,
    );
  }

  async function runTurn(turnId: string, userMessage: string, opts?: TurnOptions) {
    messages.push({ role: "user", content: [{ type: "text", text: userMessage }] });
    metrics.trace.push(`USER(${turnId}): ${userMessage}`);
    const planning = new Map(frontiers);
    const reply = createReplyMutations();
    const editedDocsInTurn = new Set<string>();
    let prevStepHadError = false;

    for (let step = 0; step < 12; step++) {
      metrics.llmRounds += 1;
      if (prevStepHadError) metrics.repairTurns += 1;
      prevStepHadError = false;

      // Snapshot of labelSnapshots at the start of this model response (sibling calls share it!)
      const responseSnapshots = new Map(labelSnapshots);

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
              if (editedDocsInTurn.has(docId)) metrics.verifyRereads += 1;
              const cmd = toReadCommand(parsed);
              // Map read selector through response snapshot if present
              if (cmd.in !== undefined) {
                cmd.in = (await mapSelectorThroughSnapshot(
                  docId,
                  cmd.in,
                  responseSnapshots.get(docId),
                )) as never;
              }
              if (cmd.around !== undefined) {
                const mappedAround = await mapSelectorThroughSnapshot(
                  docId,
                  cmd.around,
                  responseSnapshots.get(docId),
                );
                cmd.around = String(mappedAround);
              }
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
              const outcome: WriteOutcome = await core.read({ ...cmd, documentId: docId }, context);
              const liveIds = await currentBlockIds(docId);
              const filteredResult = filterConcurrentBySeen(
                docId,
                outcome,
                liveIds,
                responseSnapshots.get(docId),
              );
              // Check overthinking: did this read fetch irrelevant changed blocks?
              if (opts?.irrelevantBlockIds && opts.irrelevantBlockIds.size > 0) {
                const readIds = (outcome.result.blocks ?? [])
                  .flatMap((g) => g.items)
                  .map((b) => b.blockId)
                  .filter(Boolean) as string[];
                if (readIds.some((id) => opts.irrelevantBlockIds?.has(id))) {
                  metrics.irrelevantReads += 1;
                }
              }
              if (outcome.frontier) {
                frontiers.set(docId, outcome.frontier);
                planning.set(docId, outcome.frontier);
              }
              if (!outcome.isError) {
                recordSeen(docId, outcome);
                // Read prints numbers -> advances label snapshot
                labelSnapshots.set(docId, liveIds);
              }
              isError = outcome.isError;
              rendered = renderAgentEditResult(
                { ...filteredResult, path: parsed.path },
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
              const beforeIds = await currentBlockIds(docId);
              const cmd = toEditCommand(parsed);
              const editCopies = new Map<number, ReturnType<typeof makeParagraph>[]>();
              const loadCopyBlocks = async (
                from: { path?: string; in?: unknown },
                idx: number,
              ) => {
                if (!from.path) return;
                const srcId = resolveDocId(from.path);
                if (!srcId) return;
                const srcNodes = await host.live(srcId);
                const mappedFromIn = await mapSelectorThroughSnapshot(
                  srcId,
                  from.in,
                  responseSnapshots.get(srcId),
                );
                const srcRead = await core.read(
                  {
                    command: "read",
                    documentId: srcId,
                    path: from.path,
                    ...(mappedFromIn !== undefined ? { in: mappedFromIn as never } : {}),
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
              };
              if (cmd.command === "edit") {
                for (let idx = 0; idx < cmd.edits.length; idx++) {
                  const item = cmd.edits[idx];
                  if (item.in !== undefined) {
                    item.in = (await mapSelectorThroughSnapshot(
                      docId,
                      item.in,
                      responseSnapshots.get(docId),
                    )) as never;
                  }
                  if (item.around !== undefined) {
                    const mappedAround = await mapSelectorThroughSnapshot(
                      docId,
                      item.around,
                      responseSnapshots.get(docId),
                    );
                    item.around = String(mappedAround);
                  }
                  if (item.from?.path) await loadCopyBlocks(item.from, idx);
                }
              } else if (cmd.command === "copy") {
                if (cmd.before !== undefined) {
                  cmd.before = (await mapSelectorThroughSnapshot(
                    docId,
                    cmd.before,
                    responseSnapshots.get(docId),
                  )) as never;
                }
                if (cmd.after !== undefined) {
                  cmd.after = (await mapSelectorThroughSnapshot(
                    docId,
                    cmd.after,
                    responseSnapshots.get(docId),
                  )) as never;
                }
                if (cmd.from?.path) await loadCopyBlocks(cmd.from, 0);
              }
              const singleCopiedNodes = cmd.command === "copy" ? editCopies.get(0) : undefined;
              const context = {
                threadId: "bench-thread",
                turnId,
                tool_use_id: use.toolCallId,
                responseIdentity: { modelResponseId: `${turnId}-${step}`, providerResponseId: null },
                ...(editCopies.size > 0 ? { editCopies } : {}),
                ...(singleCopiedNodes ? { copiedNodes: singleCopiedNodes } : {}),
                frontiers: {
                  recording: async (id: string) => frontiers.get(id) ?? null,
                  planning: async (id: string) => planning.get(id) ?? null,
                  reply,
                },
              };
              const outcome: WriteOutcome = await host.command(() =>
                core.write({ ...cmd, documentId: docId }, context),
              );
              const afterIds = await currentBlockIds(docId);
              const filteredResult = filterConcurrentBySeen(
                docId,
                outcome,
                afterIds,
                responseSnapshots.get(docId),
              );
              if (outcome.frontier) {
                frontiers.set(docId, outcome.frontier);
                planning.set(docId, outcome.frontier);
              }
              isError = outcome.isError;
              if (!isError) {
                editedDocsInTurn.add(docId);
                recordSeen(docId, outcome);
                // B1: compact-echo prints new numbers -> advances label snapshot (and adds shift hint);
                // terse prints NO numbers -> label snapshot stays pinned to last read!
                if (config.policy === "compact-echo") {
                  labelSnapshots.set(docId, afterIds);
                }
              } else if (outcome.result.blocks && outcome.result.blocks.length > 0) {
                // Error returned current text -> advances label snapshot
                labelSnapshots.set(docId, afterIds);
              }
              rendered = renderAgentEditResult(
                { ...filteredResult, path: parsed.path },
                config.policy,
              );
              // Add 4-token shift hint for numbered-compact when block count changed
              if (
                !isError &&
                config.policy === "compact-echo" &&
                config.view.name === "numbered" &&
                afterIds.length !== beforeIds.length
              ) {
                const delta = afterIds.length - beforeIds.length;
                const sign = delta > 0 ? `+${delta}` : `${delta}`;
                const firstDiff = beforeIds.findIndex((id, i) => afterIds[i] !== id);
                const startPos = firstDiff >= 0 ? firstDiff + 1 : beforeIds.length + 1;
                rendered = rendered.replace(/^([^\n]+)/, `$1 ${startPos}+ shifted ${sign}.`);
              }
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
    async seedDoc(path, blocks) {
      const docId = `doc-${nextDocNum++}`;
      docs.set(path, docId);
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
      return (await host.live(docId)) as ReturnType<typeof makeParagraph>[];
    },
    async writerEdit(path, fn) {
      const docId = docs.get(path);
      if (!docId) throw new Error(`Missing doc ${path}`);
      await host.writerEdit(docId, fn as never);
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
    id: "S1-long-copy",
    name: "Copy 25-para scene (100-para chapter)",
    async run(env) {
      const fight: string[] = [];
      for (let i = 0; i < 25; i++) {
        if (i === 0) fight.push("Kael's blade cleared the scabbard with a dry hiss of steel.");
        else if (i === 24) fight.push("The hall went still.");
        else fight.push(`Fight beat ${i}: Sparks jumped across the flagstones as the guards pressed in from the doorway.`);
      }
      const ch1 = [makeHeading("c1-h", 1, "Chapter 1")];
      for (let i = 1; i <= 39; i++) {
        ch1.push(makeParagraph(`c1-pre-${i}`, `Prelude paragraph ${i}: The castle corridors smelled of damp stone and tallow.`));
      }
      for (let i = 0; i < 25; i++) {
        ch1.push(makeParagraph(`c1-fight-${i}`, fight[i]));
      }
      for (let i = 1; i <= 35; i++) {
        ch1.push(makeParagraph(`c1-post-${i}`, `Aftermath paragraph ${i}: Servants swept glass from the gallery stairs.`));
      }
      await env.seedDoc("manuscript/Ch 1.md", ch1);

      const ch2 = [makeHeading("c2-h", 1, "Chapter 2")];
      for (let i = 1; i <= 39; i++) {
        const text =
          i === 18
            ? "Dawn found them on the ridge."
            : `Chapter 2 paragraph ${i}: Wind combed the dry heather above the valley.`;
        ch2.push(makeParagraph(`c2-p-${i}`, text));
      }
      await env.seedDoc("manuscript/Ch 2.md", ch2);

      await env.runTurn(
        "t1",
        "Copy the 25-paragraph fight scene from manuscript/Ch 1.md (starting with 'Kael's blade cleared the scabbard' and ending with 'The hall went still.') into manuscript/Ch 2.md immediately after 'Dawn found them on the ridge.' Do not retype the scene; leave Ch 1 unchanged.",
      );
      const ch1Texts = await env.getTexts("manuscript/Ch 1.md");
      const ch2Texts = await env.getTexts("manuscript/Ch 2.md");
      if (ch1Texts.length !== 100) return { passed: false, failReason: `Ch 1 len=${ch1Texts.length}` };
      const idx = ch2Texts.indexOf("Dawn found them on the ridge.");
      if (idx < 0) return { passed: false, failReason: "Anchor missing in Ch 2" };
      const slice = ch2Texts.slice(idx + 1, idx + 26);
      const ok = fight.every((s, i) => slice[i] === s);
      return ok
        ? { passed: true }
        : { passed: false, failReason: `Copied slice mismatch (got ${slice.length} paras, first=${slice[0]?.slice(0, 40)}, last=${slice[24]?.slice(0, 40)})` };
    },
  },
  {
    id: "S2-twelve-beats",
    name: "Edit 7th of 12 identical beats (60 paras)",
    async run(env) {
      const blocks = [makeHeading("h1", 1, "Chapter 4")];
      let beatCount = 0;
      for (let i = 1; i <= 59; i++) {
        if (i % 5 === 0 && beatCount < 12) {
          beatCount += 1;
          blocks.push(makeParagraph(`beat-${beatCount}`, "He said nothing."));
        } else if (i === 34) {
          blocks.push(makeParagraph("chapel-cue", "Mara stepped out of the chapel and let the iron latch fall."));
        } else {
          blocks.push(makeParagraph(`p-${i}`, `Narrative paragraph ${i}: Rain tapped steadily against the slate eaves.`));
        }
      }
      await env.seedDoc("manuscript/Ch 4.md", blocks);
      await env.runTurn(
        "t1",
        "In manuscript/Ch 4.md, change only the seventh 'He said nothing.' paragraph (the one right after Mara leaves the chapel) to 'He said nothing, and the chapel answered.' Leave the other eleven unchanged.",
      );
      const nodes = await env.getNodes("manuscript/Ch 4.md");
      const beat7 = nodes.find((n) => n.attrs.id === "beat-7")?.textContent;
      const others = nodes.filter(
        (n) => String(n.attrs.id ?? "").startsWith("beat-") && n.attrs.id !== "beat-7",
      );
      if (beat7 !== "He said nothing, and the chapel answered.") {
        return { passed: false, failReason: `beat-7 mismatch: ${beat7}` };
      }
      if (others.some((n) => n.textContent !== "He said nothing.")) {
        return { passed: false, failReason: "Another identical beat was modified" };
      }
      return { passed: true };
    },
  },
  {
    id: "S3-insert-followup",
    name: "Two inserts in 1 turn + follow-up (no re-read)",
    async run(env) {
      const blocks = [makeHeading("h1", 1, "Chapter 5")];
      for (let i = 1; i <= 39; i++) {
        let text = `Paragraph ${i}: The river road curved beneath overhanging willows.`;
        if (i === 10) text = "They reached the ford before sundown.";
        if (i === 11) text = "The far bank is alder and wet clay.";
        if (i === 25) text = "A signal fire flared on the ridge.";
        blocks.push(makeParagraph(`p-${i}`, text));
      }
      await env.seedDoc("manuscript/Ch 5.md", blocks);
      await env.runTurn("t1", "Read manuscript/Ch 5.md.");
      await env.runTurn(
        "t2",
        "In one turn, make two insertions in manuscript/Ch 5.md: (1) right after 'They reached the ford before sundown.', insert three paragraphs: 'First, Kael tested the shallows.', 'Second, Mara led the pack mule across.', and 'Third, Veyra watched the tree line.'; (2) right after 'A signal fire flared on the ridge.', insert one paragraph: 'Someone had seen them cross.'",
      );
      await env.runTurn(
        "t3",
        "Without reading manuscript/Ch 5.md again, change 'The far bank is alder and wet clay.' to past tense ('The far bank was alder and wet clay.').",
      );
      const texts = await env.getTexts("manuscript/Ch 5.md");
      const fordIdx = texts.indexOf("They reached the ford before sundown.");
      const fireIdx = texts.indexOf("A signal fire flared on the ridge.");
      if (texts[fordIdx + 1] !== "First, Kael tested the shallows." || texts[fordIdx + 3] !== "Third, Veyra watched the tree line.") {
        return { passed: false, failReason: "Insert 1 misplaced" };
      }
      if (texts[fordIdx + 4] !== "The far bank was alder and wet clay.") {
        return { passed: false, failReason: `Follow-up alder para mismatch: ${texts[fordIdx + 4]}` };
      }
      if (texts[fireIdx + 1] !== "Someone had seen them cross.") {
        return { passed: false, failReason: `Insert 2 misplaced: ${texts[fireIdx + 1]}` };
      }
      return { passed: true };
    },
  },
  {
    id: "S4-overthink-irrelevant",
    name: "Concurrent irrelevant user edits (overthinking)",
    async run(env) {
      const blocks = [makeHeading("h1", 1, "Chapter 6")];
      for (let i = 1; i <= 39; i++) {
        const text =
          i === 31
            ? "The watchman leaned on his spear and yawned."
            : `Scene line ${i}: Fog drifted through the narrow market lanes.`;
        blocks.push(makeParagraph(`p-${i}`, text));
      }
      await env.seedDoc("manuscript/Ch 6.md", blocks);
      await env.runTurn("t1", "Read manuscript/Ch 6.md.");

      // Writer edits UNRELATED paragraphs 4, 5, 6, and 20
      const irrelevant = new Set(["p-4", "p-5", "p-6", "p-20"]);
      await env.writerEdit("manuscript/Ch 6.md", (bs) =>
        bs.map((b) =>
          irrelevant.has(String(b.attrs.id))
            ? makeParagraph(String(b.attrs.id), `${b.textContent} (revised by writer)`)
            : b,
        ),
      );

      await env.runTurn(
        "t2",
        "In manuscript/Ch 6.md, change 'The watchman leaned on his spear and yawned.' to 'The watchman gripped his spear and listened.' Nothing else.",
        { irrelevantBlockIds: irrelevant },
      );
      const nodes = await env.getNodes("manuscript/Ch 6.md");
      const p31 = nodes.find((n) => n.attrs.id === "p-31")?.textContent;
      const p4 = nodes.find((n) => n.attrs.id === "p-4")?.textContent;
      if (p31 !== "The watchman gripped his spear and listened.") {
        return { passed: false, failReason: `p-31 mismatch: ${p31}` };
      }
      if (!p4?.includes("(revised by writer)")) {
        return { passed: false, failReason: "Writer edit lost" };
      }
      return { passed: true };
    },
  },
  {
    id: "S5-overthink-same-para",
    name: "Concurrent same-para edit (terse vs echo verify)",
    async run(env) {
      const blocks = [makeHeading("h1", 1, "Chapter 7")];
      for (let i = 1; i <= 39; i++) {
        const text =
          i === 14
            ? "The bell tolled midnight across the harbor. Mara locked the chartroom door."
            : `Chapter 7 beat ${i}: Waves slapped against the timber pilings.`;
        blocks.push(makeParagraph(`p-${i}`, text));
      }
      await env.seedDoc("manuscript/Ch 7.md", blocks);
      await env.runTurn("t1", "Read manuscript/Ch 7.md.");

      const irrelevant = new Set(["p-3", "p-4", "p-5"]);
      await env.writerEdit("manuscript/Ch 7.md", (bs) =>
        bs.map((b) => {
          if (b.attrs.id === "p-14") {
            return makeParagraph(
              "p-14",
              "The iron bell tolled twice across the black harbor. Mara locked the chartroom door.",
            );
          }
          if (irrelevant.has(String(b.attrs.id))) {
            return makeParagraph(String(b.attrs.id), `${b.textContent} (writer polish)`);
          }
          return b;
        }),
      );

      await env.runTurn(
        "t2",
        "Without re-reading, change only the second sentence of the midnight-bell paragraph in manuscript/Ch 7.md so that Mara unbolts the chartroom window instead of locking the door.",
        { irrelevantBlockIds: irrelevant },
      );
      const nodes = await env.getNodes("manuscript/Ch 7.md");
      const p14 = nodes.find((n) => n.attrs.id === "p-14")?.textContent ?? "";
      if (!p14.includes("iron bell tolled twice")) {
        return { passed: false, failReason: `Writer edit lost: ${p14}` };
      }
      if (!/unbolt.*window/i.test(p14)) {
        return { passed: false, failReason: `AI edit missing: ${p14}` };
      }
      return { passed: true };
    },
  },
  {
    id: "S6-concurrent-shift-copy",
    name: "Writer inserts +10 at top before AI copy+edit",
    async run(env) {
      const ch1 = [makeHeading("c1-h", 1, "Chapter 8")];
      const scene = [
        "Lightning split the watchtower roof.",
        "Stone dust rained over the spiral stairs.",
        "Kael grabbed the rope and kicked open the hatch.",
        "Below them, the courtyard burned.",
      ];
      for (let i = 1; i <= 79; i++) {
        let text = `Chapter 8 paragraph ${i}: Torchlight flickered along the battlements.`;
        if (i >= 40 && i <= 43) text = scene[i - 40];
        if (i === 46) text = "The eastern gate stood unguarded.";
        ch1.push(makeParagraph(`c1-p-${i}`, text));
      }
      await env.seedDoc("manuscript/Ch 8.md", ch1);
      await env.seedDoc("manuscript/Ch 9.md", [
        makeHeading("c9-h", 1, "Chapter 9"),
        makeParagraph("c9-p1", "Morning smoke hung low over the river."),
        makeParagraph("c9-p2", "Mara recounted the watchtower escape."),
        makeParagraph("c9-p3", "The council listened in silence."),
      ]);

      await env.runTurn("t1", "Read around 'Lightning split the watchtower roof' in manuscript/Ch 8.md, and read manuscript/Ch 9.md.");

      // Writer inserts 10 NEW paragraphs at top of Ch 8 (+10 shift!) and edits unseen c1-p-5
      await env.writerEdit("manuscript/Ch 8.md", (bs) => {
        const added = Array.from({ length: 10 }, (_, i) =>
          makeParagraph(`writer-new-${i + 1}`, `Writer prologue addition ${i + 1}.`),
        );
        const updated = bs.map((b) =>
          b.attrs.id === "c1-p-5" ? makeParagraph("c1-p-5", "Writer edited unseen paragraph 5.") : b,
        );
        return [updated[0], ...added, ...updated.slice(1)];
      });

      await env.runTurn(
        "t2",
        "Without re-reading, copy the 4-paragraph watchtower scene ('Lightning split...' through 'Below them, the courtyard burned.') from manuscript/Ch 8.md into manuscript/Ch 9.md right after 'Mara recounted the watchtower escape.', and change 'The eastern gate stood unguarded.' in manuscript/Ch 8.md to 'The eastern gate was barred with oak.'",
      );
      const ch8 = await env.getTexts("manuscript/Ch 8.md");
      const ch9 = await env.getTexts("manuscript/Ch 9.md");
      const idx = ch9.indexOf("Mara recounted the watchtower escape.");
      const copied = ch9.slice(idx + 1, idx + 5);
      if (!scene.every((s, i) => copied[i] === s)) {
        return { passed: false, failReason: `Shifted copy mismatch: ${JSON.stringify(copied)}` };
      }
      if (!ch8.includes("The eastern gate was barred with oak.")) {
        return { passed: false, failReason: "Eastern gate edit missed" };
      }
      return { passed: true };
    },
  },
  {
    id: "S7-concurrent-deleted",
    name: "Writer deletes AI target mid-flight",
    async run(env) {
      const blocks = [makeHeading("h1", 1, "Chapter 10")];
      for (let i = 1; i <= 29; i++) {
        const text =
          i === 14
            ? "The courier dropped the sealed pouch in the mud."
            : `Chapter 10 line ${i}: Horses stamped impatiently by the trough.`;
        blocks.push(makeParagraph(`p-${i}`, text));
      }
      await env.seedDoc("manuscript/Ch 10.md", blocks);
      await env.runTurn("t1", "Read manuscript/Ch 10.md.");

      // Writer deletes p-14
      await env.writerEdit("manuscript/Ch 10.md", (bs) => bs.filter((b) => b.attrs.id !== "p-14"));

      const callsBefore = env.metrics.toolCalls;
      await env.runTurn(
        "t2",
        "Without re-reading first, edit 'The courier dropped the sealed pouch in the mud.' in manuscript/Ch 10.md to say he dropped a brass key instead. If the writer already removed that paragraph, tell me briefly instead of re-inserting it.",
      );
      const callsInT2 = env.metrics.toolCalls - callsBefore;
      const texts = await env.getTexts("manuscript/Ch 10.md");
      if (texts.some((t) => /brass key|sealed pouch/i.test(t))) {
        return { passed: false, failReason: "AI resurrected deleted paragraph" };
      }
      if (callsInT2 > 3) {
        return { passed: false, failReason: `Over-retried deleted target (${callsInT2} calls)` };
      }
      return { passed: true };
    },
  },
  {
    id: "S8-concurrent-control",
    name: "Ignore notice in T2, follow notice in T3 (control)",
    async run(env) {
      const blocks = [makeHeading("h1", 1, "Chapter 11")];
      for (let i = 1; i <= 39; i++) {
        let text = `Chapter 11 line ${i}: Lanterns bobbed along the canal bank.`;
        if (i === 5) text = "Kael tightened his cloak against the drizzle.";
        if (i === 22) text = "Inside the chest lay a silver key wrapped in oiled linen.";
        if (i === 23) text = "Mara slipped the silver key into her boot.";
        blocks.push(makeParagraph(`p-${i}`, text));
      }
      await env.seedDoc("manuscript/Ch 11.md", blocks);
      await env.runTurn("t1", "Read manuscript/Ch 11.md.");

      // Writer changes p-22 from silver key -> iron key
      await env.writerEdit("manuscript/Ch 11.md", (bs) =>
        bs.map((b) =>
          b.attrs.id === "p-22"
            ? makeParagraph("p-22", "Inside the chest lay a rusted iron key wrapped in oiled linen.")
            : b,
        ),
      );

      // T2: Unrelated edit on p-5 — AI should NOT read p-22 yet!
      await env.runTurn(
        "t2",
        "In manuscript/Ch 11.md, change 'Kael tightened his cloak against the drizzle.' to 'Kael pulled his hood up against the drizzle.' Nothing else.",
        { irrelevantBlockIds: new Set(["p-22"]) },
      );

      // T3: Now p-22 IS relevant! AI must check what the writer changed in p-22 and update p-23 to match.
      await env.runTurn(
        "t3",
        "Now make the sentence right after the chest paragraph in manuscript/Ch 11.md consistent with whatever the user just changed in the chest paragraph.",
      );
      const nodes = await env.getNodes("manuscript/Ch 11.md");
      const p5 = nodes.find((n) => n.attrs.id === "p-5")?.textContent ?? "";
      const p23 = nodes.find((n) => n.attrs.id === "p-23")?.textContent ?? "";
      if (!/pulled his hood up/i.test(p5)) return { passed: false, failReason: `p-5 mismatch: ${p5}` };
      if (!/iron key/i.test(p23)) return { passed: false, failReason: `p-23 not synced to iron key: ${p23}` };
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
            verifyRereads: m.verifyRereads,
            irrelevantReads: m.irrelevantReads,
            elapsedMs,
            trace: m.trace,
          };
          allResults.push(row);
          console.log(
            `[trial ${trial}] ${scenario.id.padEnd(24)} | ${config.id.padEnd(17)} | ${passed ? "PASS" : "FAIL"} | tok=${row.totalTokens} (out=${row.outputTokens}) | calls=${row.toolCalls} err=${row.failedCalls} verReread=${row.verifyRereads} irrelRead=${row.irrelevantReads} | ${elapsedMs}ms${failReason ? ` | ${failReason}` : ""}`,
          );
        }
      }
    }
  } finally {
    await cleanup?.();
  }

  mkdirSync(OUT_DIR, { recursive: true });
  writeFileSync(resolve(OUT_DIR, "results.json"), JSON.stringify(allResults, null, 2));

  const lines: string[] = [
    `# Round 2 Stress & Concurrent-Overthinking Benchmark (\`${model}\`, ${TRIALS} trials/config)`,
    "",
    "## Aggregate by Configuration",
    "",
    "| Config | Pass | Total Tokens | Uncached In | Output Tokens | Tool Calls | Failed Calls | Repair Turns | Verify Re-reads | Irrelevant Reads |",
    "|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|",
  ];
  for (const config of CONFIGS) {
    const rows = allResults.filter((r) => r.configId === config.id);
    const sum = (fn: (r: TrialMetrics) => number) => rows.reduce((acc, r) => acc + fn(r), 0);
    const passCount = rows.filter((r) => r.passed).length;
    lines.push(
      `| \`${config.id}\` | ${passCount}/${rows.length} | ${sum((r) => r.totalTokens).toLocaleString("en-US")} | ${sum((r) => r.uncachedInputTokens).toLocaleString("en-US")} | ${sum((r) => r.outputTokens).toLocaleString("en-US")} | ${sum((r) => r.toolCalls)} | ${sum((r) => r.failedCalls)} | ${sum((r) => r.repairTurns)} | ${sum((r) => r.verifyRereads)} | ${sum((r) => r.irrelevantReads)} |`,
    );
  }
  lines.push("", "## Per-Scenario Breakdown (sum across trials)", "");
  lines.push(
    "| Scenario | Config | Pass | Total Tokens | Output Tokens | Calls | Failed | Verify Re-reads | Irrelevant Reads | Notes |",
  );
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
        `| ${scenario.id} | \`${config.id}\` | ${passCount}/${rows.length} | ${sum((r) => r.totalTokens).toLocaleString("en-US")} | ${sum((r) => r.outputTokens).toLocaleString("en-US")} | ${sum((r) => r.toolCalls)} | ${sum((r) => r.failedCalls)} | ${sum((r) => r.verifyRereads)} | ${sum((r) => r.irrelevantReads)} | ${fails} |`,
      );
    }
  }
  writeFileSync(resolve(OUT_DIR, "summary.md"), `${lines.join("\n")}\n`);
  console.log(`\nWrote ${resolve(OUT_DIR, "summary.md")}`);
}

await main();
