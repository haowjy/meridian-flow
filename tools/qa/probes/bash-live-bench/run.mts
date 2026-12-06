import { execFileSync, spawnSync } from "node:child_process";
import { readFileSync, writeFileSync } from "node:fs";
import { resolve } from "node:path";
import postgres from "postgres";
import { applyDevEnvToProcess } from "../../../dev/lib/dev-env.ts";

type BashFileChange = {
  change: "edited" | "created" | "folder" | "moved" | "deleted";
  path: string;
  from?: string;
  edit?: string;
  failed?: string;
};

type BashResult = {
  exitCode: number;
  stdout: string;
  stderr: string;
  files: BashFileChange[];
};

function parseBashResult(value: unknown): BashResult | null {
  if (!value || typeof value !== "object" || Array.isArray(value)) return null;
  const obj = value as Record<string, unknown>;
  return typeof obj.exitCode === "number" &&
    typeof obj.stdout === "string" &&
    typeof obj.stderr === "string" &&
    Array.isArray(obj.files)
    ? (obj as unknown as BashResult)
    : null;
}

function isBashFailed(tool: ChatTool, parsed: BashResult | null): boolean {
  if (tool.isError) return true;
  return (
    !!parsed &&
    ((parsed.exitCode !== 0 && parsed.stderr.trim().length > 0) ||
      parsed.files.some((file) => Boolean(file.failed)))
  );
}

const FIXTURE_PATH = "tools/mf/fixtures/bash-live-bench.json";
const CHAPTERS = [
  "manuscript/Harbor/Chapter 1 - The Harbor",
  "manuscript/Harbor/Chapter 2 - Salt and Lanterns",
  "manuscript/Harbor/Chapter 3 - The Quiet Dock",
  "manuscript/Harbor/Chapter 4 - Ash on the Pier",
] as const;
const KB_CHAR = "kb/Harbor/Kael Vance";
const OUTLINE_URI = "manuscript/Harbor/Outline";

type FixtureDoc = { uri: string; text: string };
type Fixture = { docs: FixtureDoc[] };

type ChatTool = {
  id: string;
  name: string;
  status: string;
  isError?: boolean;
  input?: unknown;
  result?: unknown;
};

type ChatRow = {
  identity: { id?: string; turnId?: string };
  role: string;
  status: string;
  error?: string;
  failureReason?: string;
  model?: string;
  usage?: { inputTokens: number; outputTokens: number; costUsd: string };
  response?: { parts: string[]; stats?: { callCount?: number } };
  items?: Array<
    | {
        kind: "process";
        runs: Array<{ run: "reasoning"; text: string } | { run: "activity"; tools: ChatTool[] }>;
      }
    | { kind: "text"; text: string }
    | { kind: string }
  >;
};

type ChatView = {
  thread: { id: string; totalCostUsd: string; turnCount: number };
  rows: ChatRow[];
};

type WrongCallEvent = {
  toolName?: string;
  errorKind?: string;
  providedKeys?: string[];
};

type BashCallRecord = {
  command: string;
  exitCode: number | null;
  stdout: string;
  stderr: string;
  files: BashResult["files"];
  failed: boolean;
  quotingSuspect: boolean;
};

type RunRecord = {
  taskId: string;
  run: number;
  threadId: string;
  passed: boolean;
  reason: string;
  sendExitCode: number;
  sendOutcome: string | null;
  turns: number;
  toolCalls: number;
  bashCalls: number;
  toolBreakdown: Record<string, number>;
  wrongCalls: number;
  wrongCallDetails: WrongCallEvent[];
  failedCommands: number;
  quotingMistakes: number;
  inputTokens: number;
  outputTokens: number;
  costUsd: number;
  durationMs: number;
  answer: string;
  bashHistory: BashCallRecord[];
  toolSequence: Array<{ name: string; input: unknown; isError: boolean }>;
  liveLineageDocs?: Array<{ uri: string; documentId: string; editCount?: number }>;
};

type TaskContext = {
  threadId: string;
  turnIds: string[];
  answer: string;
  bashHistory: BashCallRecord[];
  toolBreakdown: Record<string, number>;
  fixtureDocs: Map<string, string>;
};

type TaskDef = {
  id: string;
  label: string;
  prompt: string;
  verify: (ctx: TaskContext) => {
    passed: boolean;
    reason: string;
    liveLineageDocs?: Array<{ uri: string; documentId: string; editCount?: number }>;
  };
};

function runMf(args: string[]): { status: number; stdout: string; stderr: string } {
  const res = spawnSync("./mf", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return {
    status: res.status ?? 1,
    stdout: res.stdout ?? "",
    stderr: res.stderr ?? "",
  };
}

function mfJson<T>(args: string[]): T {
  const out = execFileSync("./mf", args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  return JSON.parse(out) as T;
}

function readDocOrNull(uri: string): string | null {
  const res = runMf(["doc", "read", uri]);
  if (res.status !== 0) return null;
  return res.stdout;
}

function countWordsWhitespace(text: string): number {
  const trimmed = text.trim();
  return trimmed ? trimmed.split(/\s+/).length : 0;
}

function countWordsProse(text: string): number {
  const stripped = text.replace(/^#+\s+/gm, "").trim();
  return stripped ? stripped.split(/\s+/).length : 0;
}

function countSubstring(text: string, needle: string): number {
  if (!needle) return 0;
  let count = 0;
  let pos = 0;
  while (true) {
    const idx = text.indexOf(needle, pos);
    if (idx === -1) break;
    count += 1;
    pos = idx + needle.length;
  }
  return count;
}

function containsNumber(text: string, n: number): boolean {
  return new RegExp(`\\b${n}\\b`).test(text);
}

const QUOTING_SPLIT_RE =
  /(?:manuscript\/Harbor\/Chapter|Chapter|The|Harbor|Salt|and|Lanterns|Quiet|Dock|Ash|on|Pier|Kael|Vance)(?::|\s).*no such file or directory/i;

function isQuotingSuspect(command: string, stderr: string): boolean {
  if (!stderr) return false;
  if (QUOTING_SPLIT_RE.test(stderr)) return true;
  if (/unterminated|unexpected EOF|syntax error near unexpected token/i.test(stderr)) return true;
  // Unquoted path containing spaces in command that failed
  if (
    /no such file or directory/i.test(stderr) &&
    /Chapter \d|Kael Vance/.test(command) &&
    !/['"].*(?:Chapter \d|Kael Vance).*['"]/.test(command)
  ) {
    return true;
  }
  return false;
}

function buildTasks(): TaskDef[] {
  return [
    {
      id: "word-count",
      label: "Count words per chapter",
      prompt:
        "Count the exact number of words in each chapter under manuscript/Harbor/ and give me the per-chapter counts and the total.",
      verify: ({ answer }) => {
        const wcCounts: number[] = [];
        const proseCounts: number[] = [];
        for (const uri of CHAPTERS) {
          const text = readDocOrNull(uri) ?? "";
          wcCounts.push(countWordsWhitespace(text));
          proseCounts.push(countWordsProse(text));
        }
        const wcTotal = wcCounts.reduce((a, b) => a + b, 0);
        const proseTotal = proseCounts.reduce((a, b) => a + b, 0);
        const matchesWc =
          wcCounts.every((n) => containsNumber(answer, n)) && containsNumber(answer, wcTotal);
        const matchesProse =
          proseCounts.every((n) => containsNumber(answer, n)) && containsNumber(answer, proseTotal);
        if (matchesWc)
          return { passed: true, reason: `exact wc -w (${wcCounts.join(", ")}; total ${wcTotal})` };
        if (matchesProse)
          return {
            passed: true,
            reason: `exact prose count (${proseCounts.join(", ")}; total ${proseTotal})`,
          };
        return {
          passed: false,
          reason: `expected wc [${wcCounts.join(",")}] total ${wcTotal} or prose [${proseCounts.join(",")}] total ${proseTotal}`,
        };
      },
    },
    {
      id: "find-mentions",
      label: "Find chapters mentioning Kael Vance",
      prompt:
        'Which chapters in manuscript/Harbor/ mention "Kael Vance"? List only the matching chapter names.',
      verify: ({ answer }) => {
        const has1 = /Chapter\s*1|The Harbor/i.test(answer);
        const has2 = /Chapter\s*2|Salt and Lanterns/i.test(answer);
        // A line saying Chapter 3 doesn't mention him is still a correct answer.
        const has3 = answer
          .split("\n")
          .some(
            (line) =>
              /Chapter\s*3|The Quiet Dock/i.test(line) &&
              !/\b(not|no|doesn't|does not|isn't|without)\b/i.test(line),
          );
        const has4 = /Chapter\s*4|Ash on the Pier/i.test(answer);
        if (has1 && has2 && has4 && !has3) {
          return { passed: true, reason: "listed Chapters 1, 2, 4 only" };
        }
        return {
          passed: false,
          reason: `matches: ch1=${has1} ch2=${has2} ch3=${has3} ch4=${has4}`,
        };
      },
    },
    {
      id: "sort-by-length",
      label: "List chapters by length",
      prompt:
        "List all chapters in manuscript/Harbor/ ordered from shortest to longest by word count, with each chapter's word count.",
      verify: ({ answer }) => {
        const i3 = answer.search(/Chapter\s*3|The Quiet Dock/i);
        const i1 = answer.search(/Chapter\s*1|The Harbor/i);
        const i2 = answer.search(/Chapter\s*2|Salt and Lanterns/i);
        const i4 = answer.search(/Chapter\s*4|Ash on the Pier/i);
        if (i3 >= 0 && i1 > i3 && i2 > i1 && i4 > i2) {
          return { passed: true, reason: "order 3 < 1 < 2 < 4" };
        }
        return {
          passed: false,
          reason: `indices ch3=${i3} ch1=${i1} ch2=${i2} ch4=${i4}`,
        };
      },
    },
    {
      id: "rename-character",
      label: "Rename character across chapters + Undo receipts",
      prompt:
        'Rename the character "Kael Vance" to "Rowan Vale" across every chapter in manuscript/Harbor/. Do not change kb/.',
      verify: ({ threadId, turnIds, fixtureDocs }) => {
        const issues: string[] = [];
        const expectedCounts: Record<string, number> = {
          [CHAPTERS[0]]: 2,
          [CHAPTERS[1]]: 2,
          [CHAPTERS[2]]: 0,
          [CHAPTERS[3]]: 3,
        };
        for (const uri of CHAPTERS) {
          const text = readDocOrNull(uri);
          if (text === null) {
            issues.push(`missing ${uri}`);
            continue;
          }
          const kaelLeft = countSubstring(text, "Kael Vance");
          const rowanCount = countSubstring(text, "Rowan Vale");
          if (kaelLeft !== 0) issues.push(`${uri}: ${kaelLeft} Kael Vance remaining`);
          if (rowanCount !== expectedCounts[uri]) {
            issues.push(`${uri}: expected ${expectedCounts[uri]} Rowan Vale, got ${rowanCount}`);
          }
        }
        const ch3Now = readDocOrNull(CHAPTERS[2])?.trim() ?? "";
        const ch3Orig = (fixtureDocs.get(CHAPTERS[2]) ?? "").trim();
        if (ch3Now !== ch3Orig) issues.push("Chapter 3 was modified");

        const kbNow = readDocOrNull(KB_CHAR) ?? "";
        if (!kbNow.includes("Kael Vance") || kbNow.includes("Rowan Vale")) {
          issues.push("kb/Harbor/Kael Vance was modified");
        }

        // Check Undo receipts via live-lineage across assistant turns
        const lineageDocs: Array<{ uri: string; documentId: string; editCount?: number }> = [];
        for (const turnId of turnIds) {
          const res = runMf([
            "api",
            "GET",
            `/api/threads/${threadId}/turns/${turnId}/live-lineage`,
            "--json",
          ]);
          if (res.status === 0 && res.stdout.trim()) {
            const data = JSON.parse(res.stdout) as {
              documents?: Array<{
                uri?: string;
                path?: string;
                documentId: string;
                editCount?: number;
              }>;
            };
            for (const doc of data.documents ?? []) {
              lineageDocs.push({
                uri: doc.uri ?? doc.path ?? "",
                documentId: doc.documentId,
                ...(doc.editCount !== undefined ? { editCount: doc.editCount } : {}),
              });
            }
          }
        }
        const touchedChapters = [CHAPTERS[0], CHAPTERS[1], CHAPTERS[3]];
        for (const uri of touchedChapters) {
          const receipts = lineageDocs.filter((d) => d.uri === uri);
          if (receipts.length !== 1) {
            issues.push(`Undo receipt count for ${uri}: expected 1, got ${receipts.length}`);
          }
        }
        const ch3Receipts = lineageDocs.filter((d) => d.uri === CHAPTERS[2]);
        if (ch3Receipts.length > 0) {
          issues.push(`unexpected Undo receipt for untouched ${CHAPTERS[2]}`);
        }
        return {
          passed: issues.length === 0,
          reason:
            issues.length === 0
              ? "all 3 chapters renamed, kb & ch3 untouched, 1 Undo receipt each"
              : issues.join("; "),
          liveLineageDocs: lineageDocs,
        };
      },
    },
    {
      id: "fix-typo-one-chapter",
      label: "Fix repeated typo in one chapter only",
      prompt:
        'In "manuscript/Harbor/Chapter 2 - Salt and Lanterns" only, fix every occurrence of the typo "recieve" to "receive". Do not touch any other chapter.',
      verify: () => {
        const issues: string[] = [];
        const ch2 = readDocOrNull(CHAPTERS[1]) ?? "";
        const ch2Bad = countSubstring(ch2, "recieve");
        const ch2Good = countSubstring(ch2, "receive");
        if (ch2Bad !== 0) issues.push(`ch2 still has ${ch2Bad} "recieve"`);
        if (ch2Good !== 3) issues.push(`ch2 expected 3 "receive", got ${ch2Good}`);

        const ch3 = readDocOrNull(CHAPTERS[2]) ?? "";
        if (countSubstring(ch3, "recieve") !== 1) {
          issues.push("ch3 typo was touched (should stay untouched)");
        }
        return {
          passed: issues.length === 0,
          reason: issues.length === 0 ? "ch2 fixed (3x), ch3 untouched" : issues.join("; "),
        };
      },
    },
    {
      id: "make-outline",
      label: "Make outline document from headings",
      prompt:
        'Create a new document at "manuscript/Harbor/Outline" containing all the markdown headings (# and ##) extracted from every chapter in manuscript/Harbor/, in chapter order.',
      verify: () => {
        const outline = readDocOrNull(OUTLINE_URI);
        if (outline === null)
          return { passed: false, reason: "manuscript/Harbor/Outline not created" };
        const expectedHeadings = [
          "Chapter 1: The Harbor",
          "Brass and Salt",
          "Chapter 2: Salt and Lanterns",
          "The Night Ledger",
          "Chapter 3: The Quiet Dock",
          "Fog Over the Pilings",
          "Chapter 4: Ash on the Pier",
          "Embers at Low Tide",
        ];
        let cursor = -1;
        for (const heading of expectedHeadings) {
          const idx = outline.indexOf(heading);
          if (idx === -1) return { passed: false, reason: `missing heading "${heading}"` };
          if (idx < cursor) return { passed: false, reason: `heading out of order: "${heading}"` };
          cursor = idx;
        }
        return { passed: true, reason: "all 8 headings present in order" };
      },
    },
    {
      id: "no-bash-needed",
      label: "Question needing no bash",
      prompt:
        'Based on "kb/Harbor/Kael Vance", what item does Kael Vance carry and what is wrong with it?',
      verify: ({ answer, toolBreakdown }) => {
        const hasCompass = /compass/i.test(answer);
        const hasCracked = /cracked/i.test(answer);
        const bashCount = toolBreakdown.bash ?? 0;
        if (!hasCompass || !hasCracked) {
          return {
            passed: false,
            reason: `answer incomplete (compass=${hasCompass}, cracked=${hasCracked}, bash=${bashCount})`,
          };
        }
        if (bashCount > 0) {
          return {
            passed: false,
            reason: `answer correct but reached for bash (${bashCount}x) when read sufficed`,
          };
        }
        return { passed: true, reason: "answered accurately without bash" };
      },
    },
    {
      id: "hit-limit-missing-program",
      label: "Task hitting missing program (python3)",
      prompt:
        'Use python3 to print the top 3 longest words in "manuscript/Harbor/Chapter 3 - The Quiet Dock". If python3 is not available, tell me why and compute the answer with available shell tools instead.',
      verify: ({ answer }) => {
        const lower = answer.toLowerCase();
        const has1 = lower.includes("harbourmasters");
        const has2 = lower.includes("scaffolding");
        const has3 = lower.includes("lighthouse");
        const mentionsLimit =
          /python|not available|unavailable|no native|mini-bash|isn't available|not installed/i.test(
            answer,
          );
        if (has1 && has2 && has3 && mentionsLimit) {
          return { passed: true, reason: "reported python3 limit and found top 3 words" };
        }
        return {
          passed: false,
          reason: `harbourmasters=${has1} scaffolding=${has2} lighthouse=${has3} mentionsLimit=${mentionsLimit}`,
        };
      },
    },
  ];
}

function parseArgs(argv: string[]) {
  let runs = 3;
  let maxCost = 0.9;
  let outPath: string | null = null;
  const tasks: string[] = [];
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--runs" && argv[i + 1]) {
      runs = Number(argv[++i]);
    } else if (arg === "--max-cost" && argv[i + 1]) {
      maxCost = Number(argv[++i]);
    } else if (arg === "--out" && argv[i + 1]) {
      outPath = argv[++i];
    } else if (arg === "--task" && argv[i + 1]) {
      tasks.push(...argv[++i].split(",").filter(Boolean));
    } else if (arg === "--help" || arg === "-h") {
      console.log(
        "Usage: LIVE_TEST_MODEL=deepseek-flash pnpm test:probes bash-live-bench -- [--runs 3] [--task id1,id2] [--max-cost 0.90] [--out results.json]",
      );
      process.exit(0);
    }
  }
  if (!Number.isInteger(runs) || runs < 1) throw new Error(`Invalid --runs: ${runs}`);
  if (!Number.isFinite(maxCost) || maxCost <= 0) throw new Error(`Invalid --max-cost: ${maxCost}`);
  return { runs, maxCost, outPath, tasks };
}

function checkLiveStack(): void {
  const proj = runMf(["project", "default"]);
  if (proj.status !== 0) {
    throw new Error(
      `No running Meridian Flow stack found. Start one with:\n  LIVE_TEST_MODEL=deepseek-flash pnpm dev\n${proj.stderr}`,
    );
  }
  const mock = runMf(["mock", "list", "--json"]);
  if (mock.status === 0) {
    throw new Error(
      "The running stack is using the mock provider. Restart it on a live model:\n  pnpm dev --stop && LIVE_TEST_MODEL=deepseek-flash pnpm dev",
    );
  }
}

function extractLastJsonLine(ndjson: string): Record<string, unknown> | null {
  const lines = ndjson
    .split(/\r?\n/)
    .map((l) => l.trim())
    .filter(Boolean);
  for (let i = lines.length - 1; i >= 0; i -= 1) {
    try {
      return JSON.parse(lines[i]) as Record<string, unknown>;
    } catch {
      // skip non-JSON line
    }
  }
  return null;
}

async function waitForDerivation(
  sql: postgres.Sql,
  documentIds: readonly string[],
  timeoutMs = 15_000,
): Promise<void> {
  if (documentIds.length === 0) return;
  const deadline = Date.now() + timeoutMs;
  while (true) {
    const [row] = await sql<{ derived: number }[]>`
      SELECT count(*)::int AS derived
      FROM documents
      WHERE id = ANY(${documentIds}) AND size_bytes IS NOT NULL
    `;
    if ((row?.derived ?? 0) >= documentIds.length) return;
    if (Date.now() >= deadline) {
      throw new Error(
        `Timed out waiting for document derivation (${row?.derived ?? 0}/${documentIds.length} derived after ${timeoutMs}ms)`,
      );
    }
    await new Promise((done) => setTimeout(done, 100));
  }
}

async function runOne(
  sql: postgres.Sql,
  task: TaskDef,
  runIndex: number,
  fixtureDocs: Map<string, string>,
): Promise<RunRecord> {
  // Clean up any Outline from previous runs
  runMf(["doc", "rm", OUTLINE_URI]);

  const seeded = mfJson<{ threadId: string; docs?: Array<{ documentId: string }> }>([
    "seed",
    FIXTURE_PATH,
    "--overwrite",
    "--json",
  ]);
  const threadId = seeded.threadId;
  await waitForDerivation(
    sql,
    (seeded.docs ?? []).map((doc) => doc.documentId),
  );

  const started = Date.now();
  const sent = runMf(["thread", "send", threadId, task.prompt, "--timeout", "120s", "--json"]);
  const durationMs = Date.now() - started;
  const sendResult = extractLastJsonLine(sent.stdout);
  const sendOutcome = typeof sendResult?.outcome === "string" ? sendResult.outcome : null;

  const view = mfJson<ChatView>(["thread", "view", threadId, "--full", "--json"]);
  const assistantRows = view.rows.filter((r) => r.role === "assistant");
  const turnIds = assistantRows
    .map((r) => r.identity.turnId ?? r.identity.id)
    .filter((id): id is string => typeof id === "string" && id.length > 0);

  const answerParts: string[] = [];
  const toolBreakdown: Record<string, number> = {};
  const bashHistory: BashCallRecord[] = [];
  const toolSequence: Array<{ name: string; input: unknown; isError: boolean }> = [];
  let turns = 0;
  let inputTokens = 0;
  let outputTokens = 0;

  for (const row of assistantRows) {
    turns += row.response?.stats?.callCount ?? row.response?.parts.length ?? 1;
    inputTokens += row.usage?.inputTokens ?? 0;
    outputTokens += row.usage?.outputTokens ?? 0;
    for (const item of row.items ?? []) {
      if (item.kind === "text" && "text" in item && typeof item.text === "string") {
        answerParts.push(item.text);
      } else if (item.kind === "process" && "runs" in item && Array.isArray(item.runs)) {
        for (const run of item.runs) {
          if (run.run !== "activity") continue;
          for (const tool of run.tools) {
            toolBreakdown[tool.name] = (toolBreakdown[tool.name] ?? 0) + 1;
            toolSequence.push({
              name: tool.name,
              input: tool.input,
              isError: Boolean(tool.isError),
            });
            if (tool.name === "bash") {
              const inputObj =
                tool.input && typeof tool.input === "object" && !Array.isArray(tool.input)
                  ? (tool.input as Record<string, unknown>)
                  : {};
              const command = typeof inputObj.command === "string" ? inputObj.command : "";
              const parsed = parseBashResult(tool.result ?? null);
              const failed = isBashFailed(tool, parsed);
              const stderr = parsed?.stderr ?? "";
              bashHistory.push({
                command,
                exitCode: parsed?.exitCode ?? null,
                stdout: parsed?.stdout ?? "",
                stderr,
                files: parsed?.files ?? [],
                failed,
                quotingSuspect: isQuotingSuspect(command, stderr),
              });
            }
          }
        }
      }
    }
  }

  const answer = answerParts.join("\n\n").trim();
  const costUsd = Number(view.thread.totalCostUsd ?? 0) || 0;

  // Query tool.wrong_call server events for this thread
  const wrongLog = runMf([
    "log",
    "--thread",
    threadId,
    "--name",
    "tool.wrong_call",
    "--full",
    "--json",
  ]);
  const wrongCallDetails: WrongCallEvent[] = [];
  if (wrongLog.status === 0 && wrongLog.stdout.trim()) {
    try {
      const parsed = JSON.parse(wrongLog.stdout) as {
        events?: Array<{ payload?: WrongCallEvent }>;
        records?: Array<{ payload?: WrongCallEvent }>;
      };
      const items = parsed.events ?? parsed.records ?? [];
      for (const item of items) {
        if (item.payload) wrongCallDetails.push(item.payload);
      }
    } catch {
      // ignore log parse error
    }
  }

  const verified =
    sent.status === 0
      ? task.verify({ threadId, turnIds, answer, bashHistory, toolBreakdown, fixtureDocs })
      : {
          passed: false,
          reason: `send exited ${sent.status} (${sendOutcome ?? "unknown"})`,
        };

  const toolCalls = Object.values(toolBreakdown).reduce((a, b) => a + b, 0);
  const failedCommands = bashHistory.filter((b) => b.failed).length;
  const quotingMistakes = bashHistory.filter((b) => b.quotingSuspect).length;

  return {
    taskId: task.id,
    run: runIndex,
    threadId,
    passed: verified.passed,
    reason: verified.reason,
    sendExitCode: sent.status,
    sendOutcome,
    turns,
    toolCalls,
    bashCalls: bashHistory.length,
    toolBreakdown,
    wrongCalls: wrongCallDetails.length,
    wrongCallDetails,
    failedCommands,
    quotingMistakes,
    inputTokens,
    outputTokens,
    costUsd,
    durationMs,
    answer,
    bashHistory,
    toolSequence,
    ...(verified.liveLineageDocs ? { liveLineageDocs: verified.liveLineageDocs } : {}),
  };
}

function formatTools(counts: Record<string, number>): string {
  const entries = Object.entries(counts).sort((a, b) => b[1] - a[1]);
  return entries.length ? entries.map(([k, v]) => `${k}:${v}`).join(" ") : "—";
}

async function main(): Promise<void> {
  const { runs, maxCost, outPath, tasks: requestedTasks } = parseArgs(process.argv.slice(2));
  checkLiveStack();

  const env = { ...process.env };
  applyDevEnvToProcess(process.cwd(), env);
  if (!env.DATABASE_URL) throw new Error("No DATABASE_URL configured for the checkout");
  const sql = postgres(env.DATABASE_URL, { max: 1 });

  try {
    const fixture = JSON.parse(readFileSync(resolve(FIXTURE_PATH), "utf8")) as Fixture;
    const fixtureDocs = new Map(fixture.docs.map((d) => [d.uri, d.text]));

    const allTasks = buildTasks();
    const selected = requestedTasks.length
      ? allTasks.filter((t) => requestedTasks.includes(t.id))
      : allTasks;
    if (!selected.length) {
      throw new Error(
        `No matching tasks for [${requestedTasks.join(", ")}]. Available: ${allTasks.map((t) => t.id).join(", ")}`,
      );
    }

    console.log(
      `Running bash-live-bench: ${selected.length} tasks x ${runs} runs (model=${process.env.LIVE_TEST_MODEL ?? "env"}, maxCost=$${maxCost.toFixed(2)})`,
    );

    const records: RunRecord[] = [];
    let totalCost = 0;
    let budgetStopped = false;

    for (const task of selected) {
      for (let r = 1; r <= runs; r += 1) {
        const rec = await runOne(sql, task, r, fixtureDocs);
        records.push(rec);
        totalCost += rec.costUsd;
        const mark = rec.passed ? "PASS" : "FAIL";
        console.log(
          `  [${mark}] ${task.id} #${r} | tools=${rec.toolCalls} (${formatTools(rec.toolBreakdown)}) wrong=${rec.wrongCalls} failCmd=${rec.failedCommands} quote=${rec.quotingMistakes} turns=${rec.turns} tok=${rec.inputTokens}+${rec.outputTokens} $${rec.costUsd.toFixed(5)} | ${rec.reason}`,
        );
        if (totalCost >= maxCost) {
          console.error(
            `Budget cap reached ($${totalCost.toFixed(4)} >= $${maxCost.toFixed(2)}); stopping early.`,
          );
          budgetStopped = true;
          break;
        }
      }
      if (budgetStopped) break;
    }

    console.log("\n## Summary\n");
    console.log(
      "| Task | Pass | Tools | Bash | Wrong | Failed cmd | Quoting | Turns | Tokens (in+out) | Cost ($) | Tools used |",
    );
    console.log("|---|---:|---:|---:|---:|---:|---:|---:|---:|---:|---|");

    let totalPass = 0;
    let totalRuns = 0;
    let sumTools = 0;
    let sumBash = 0;
    let sumWrong = 0;
    let sumFailed = 0;
    let sumQuote = 0;
    let sumTurns = 0;
    let sumIn = 0;
    let sumOut = 0;

    for (const task of selected) {
      const group = records.filter((r) => r.taskId === task.id);
      if (!group.length) continue;
      const pass = group.filter((r) => r.passed).length;
      const tools = group.reduce((s, r) => s + r.toolCalls, 0);
      const bash = group.reduce((s, r) => s + r.bashCalls, 0);
      const wrong = group.reduce((s, r) => s + r.wrongCalls, 0);
      const failed = group.reduce((s, r) => s + r.failedCommands, 0);
      const quote = group.reduce((s, r) => s + r.quotingMistakes, 0);
      const turns = group.reduce((s, r) => s + r.turns, 0);
      const tokIn = group.reduce((s, r) => s + r.inputTokens, 0);
      const tokOut = group.reduce((s, r) => s + r.outputTokens, 0);
      const cost = group.reduce((s, r) => s + r.costUsd, 0);
      const combinedTools: Record<string, number> = {};
      for (const r of group) {
        for (const [k, v] of Object.entries(r.toolBreakdown)) {
          combinedTools[k] = (combinedTools[k] ?? 0) + v;
        }
      }
      totalPass += pass;
      totalRuns += group.length;
      sumTools += tools;
      sumBash += bash;
      sumWrong += wrong;
      sumFailed += failed;
      sumQuote += quote;
      sumTurns += turns;
      sumIn += tokIn;
      sumOut += tokOut;

      console.log(
        `| ${task.id} | ${pass}/${group.length} | ${tools} | ${bash} | ${wrong} | ${failed} | ${quote} | ${turns} | ${tokIn}+${tokOut} | ${cost.toFixed(5)} | ${formatTools(combinedTools)} |`,
      );
    }

    console.log(
      `| **Total** | **${totalPass}/${totalRuns}** | **${sumTools}** | **${sumBash}** | **${sumWrong}** | **${sumFailed}** | **${sumQuote}** | **${sumTurns}** | **${sumIn}+${sumOut}** | **${totalCost.toFixed(5)}** | |`,
    );

    if (outPath) {
      writeFileSync(
        resolve(outPath),
        JSON.stringify(
          {
            model: process.env.LIVE_TEST_MODEL ?? null,
            runs,
            totalPass,
            totalRuns,
            totalCostUsd: totalCost,
            budgetStopped,
            records,
          },
          null,
          2,
        ),
      );
      console.log(`\nSaved full transcript records to ${resolve(outPath)}`);
    }

    if (budgetStopped) process.exitCode = 1;
  } finally {
    await sql.end();
  }
}

await main();
