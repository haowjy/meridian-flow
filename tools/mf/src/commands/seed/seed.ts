import { randomUUID } from "node:crypto";
import { readFileSync } from "node:fs";
import path from "node:path";
import { newDraftId } from "@meridian/contracts";
import type { SetChatDraftResult } from "@meridian/contracts/drafts";
import { apiProjectWorksPath, apiThreadPath } from "@meridian/contracts/protocol";
import { workAnswerSchema, worksSnapshotSchema } from "@meridian/contracts/works";
import { EXIT, type ExitCode, usageError } from "../../core/cli-error";
import { type CommandSpec, flag, parseDuration, requirePositional } from "../../core/command";
import { jsonResponse, unknownJsonResponse } from "../../core/session";
import { putDocument } from "../doc/put";
import { resolveProjectId } from "../project/resolve";
import { createThread } from "../thread/create";
import { finishResult, type Result, terminalResult } from "../thread/result";
import { type SendFields, sendMessage } from "../thread/send";
import { runBranchedChatSeed } from "./branched-chat";

type SeedMessage = {
  text: string;
  refs?: string[];
  skills?: string[];
  mock?: unknown;
  timeout?: string;
};

type SeedThread = {
  agent?: string;
  work?: string;
  title?: string;
  draft?: boolean;
  messages?: SeedMessage[];
};

export type SeedFixture = {
  project?: string;
  overwrite?: boolean;
  works?: string[];
  docs?: { uri: string; text?: string; file?: string; work?: string }[];
  thread?: SeedThread;
  threads?: SeedThread[];
  messages?: SeedMessage[];
};

function isStringArray(value: unknown): value is string[] {
  return Array.isArray(value) && value.every((entry) => typeof entry === "string");
}

export function parseSeedFixture(raw: unknown): SeedFixture {
  const fail = (message: string): never => {
    throw usageError(`Invalid seed fixture: ${message}`);
  };
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) fail("expected an object");
  const fixture = raw as Record<string, unknown>;
  for (const key of Object.keys(fixture)) {
    if (!["project", "overwrite", "docs", "works", "thread", "threads", "messages"].includes(key))
      fail(`unknown key "${key}"`);
  }
  if (fixture.project !== undefined && typeof fixture.project !== "string")
    fail("project must be a string");
  if (fixture.overwrite !== undefined && typeof fixture.overwrite !== "boolean")
    fail("overwrite must be a boolean");
  if (fixture.docs !== undefined) {
    if (!Array.isArray(fixture.docs)) fail("docs must be an array");
    (fixture.docs as unknown[]).forEach((doc, index) => {
      const entry = doc as Record<string, unknown>;
      if (typeof entry?.uri !== "string") fail(`docs[${index}].uri must be a string`);
      for (const key of ["text", "file", "work"]) {
        if (entry[key] !== undefined && typeof entry[key] !== "string")
          fail(`docs[${index}].${key} must be a string`);
      }
      if ((entry.text === undefined) === (entry.file === undefined)) {
        fail(`docs[${index}] needs exactly one of text or file`);
      }
    });
  }
  function validateMessages(raw: unknown, field: string) {
    if (raw === undefined) return;
    if (!Array.isArray(raw)) return fail(`${field} must be an array`);
    raw.forEach((message, index) => {
      const entry = message as Record<string, unknown>;
      const at = `${field}[${index}]`;
      if (typeof entry?.text !== "string" || !entry.text) fail(`${at}.text is required`);
      if (entry.refs !== undefined && !isStringArray(entry.refs))
        fail(`${at}.refs must be strings`);
      if (entry.skills !== undefined && !isStringArray(entry.skills))
        fail(`${at}.skills must be strings`);
      if (entry.timeout !== undefined && typeof entry.timeout !== "string")
        fail(`${at}.timeout must be a string`);
      if (typeof entry.timeout === "string") parseDuration(entry.timeout, `${at}.timeout`);
    });
  }
  function validateThread(raw: unknown, field: string) {
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
      return fail(`${field} must be an object`);
    const entry = raw as Record<string, unknown>;
    for (const key of ["title", "agent", "work"]) {
      if (entry[key] !== undefined && typeof entry[key] !== "string")
        fail(`${field}.${key} must be a string`);
    }
    if (entry.draft !== undefined && typeof entry.draft !== "boolean")
      fail(`${field}.draft must be a boolean`);
    validateMessages(entry.messages, `${field}.messages`);
  }
  if (fixture.works !== undefined) {
    const { works } = fixture;
    if (!isStringArray(works) || works.some((name) => !name.trim()))
      fail("works must be nonempty names");
    else if (new Set(works.map((name) => name.trim())).size !== works.length)
      fail("work names must be unique in the fixture");
  }
  if (fixture.thread !== undefined) validateThread(fixture.thread, "thread");
  if (fixture.threads !== undefined) {
    if (fixture.thread !== undefined) fail("use either thread or threads");
    if (Array.isArray(fixture.threads))
      fixture.threads.forEach((thread, index) => {
        validateThread(thread, `threads[${index}]`);
      });
    else fail("threads must be an array");
  }
  if (fixture.messages !== undefined) {
    if (fixture.thread === undefined) fail("top-level messages need a thread");
    else if ((fixture.thread as SeedThread).messages !== undefined)
      fail("put messages inside or outside thread, not both");
    validateMessages(fixture.messages, "messages");
  }
  return fixture as SeedFixture;
}

export const seedCommand: CommandSpec = {
  path: ["seed"],
  summary: "Set up Works, docs, threads and messages (exit = worst send outcome)",
  args: "<fixture.json | scenario | ->",
  route: "composes Work creation + doc put + thread create + thread send",
  options: {
    overwrite: { type: "boolean", description: "Replace docs that already exist" },
  },
  examples: [
    "./mf seed tools/mf/fixtures/basic.json",
    "./mf seed tools/mf/fixtures/basic.json --json | jq -r .threadId",
    "./mf seed branched-chat --json",
    "./mf seed marketplace",
  ],
  async run(ctx) {
    const fixturePath = requirePositional(ctx, 0, "<fixture.json | scenario | ->");
    if (fixturePath === "branched-chat") return runBranchedChatSeed(ctx);
    if (fixturePath === "marketplace") {
      const session = await ctx.session();
      const result = await session.request("POST", "/api/debug/marketplace/sync", undefined, {
        timeoutMs: 120_000,
        decode: (body, request) =>
          unknownJsonResponse(body, request) as {
            published: string[];
            upToDate: string[];
            failed: string[];
          },
      });
      ctx.out.result(result, (value) =>
        [
          ...value.published.map((slug) => `published ${slug}`),
          ...value.upToDate.map((slug) => `up-to-date ${slug}`),
          ...value.failed.map((slug) => `failed ${slug}`),
        ].join("\n"),
      );
      return result.failed.length > 0 ? EXIT.failed : EXIT.ok;
    }
    let raw: unknown;
    try {
      raw = JSON.parse(readFileSync(fixturePath === "-" ? 0 : fixturePath, "utf8"));
    } catch (error) {
      throw usageError(`Cannot read fixture ${fixturePath}: ${(error as Error).message}`);
    }
    const fixture = parseSeedFixture(raw);
    const baseDir = fixturePath === "-" ? process.cwd() : path.dirname(path.resolve(fixturePath));
    const overwrite = flag(ctx, "overwrite") || fixture.overwrite === true;
    const session = await ctx.session();
    const projectId = await resolveProjectId(session, fixture.project);

    const works = new Map<string, { id: string; handle: string; draftId: string | null }>();
    const names = fixture.works ?? [];
    if (names.length) {
      const route = apiProjectWorksPath(projectId);
      const { works: existing } = await session.request("GET", route, undefined, {
        decode: jsonResponse(worksSnapshotSchema),
      });
      for (const key of names) {
        const name = key.trim();
        const work =
          existing.find((entry) => entry.name === name && !entry.deletedAt && !entry.archivedAt) ??
          (await session.request(
            "POST",
            route,
            { commandId: randomUUID(), name },
            { decode: jsonResponse(workAnswerSchema) },
          ));
        if (!work.handle) throw new Error(`Work ${work.id} has no handle`);
        works.set(name, { id: work.id, handle: work.handle, draftId: work.draftId });
      }
    }
    const resolveWork = (work?: string) => work && (works.get(work.trim())?.handle ?? work);
    const docs = [];
    for (const doc of fixture.docs ?? []) {
      const content =
        doc.file !== undefined
          ? readFileSync(path.resolve(baseDir, doc.file), "utf8")
          : (doc.text ?? "");
      const result = await putDocument(session, {
        projectId,
        uri: doc.uri,
        content,
        work: resolveWork(doc.work),
        overwrite,
      });
      ctx.out.note(
        result.replaced
          ? `deleted ${result.previousDocumentId}, created ${result.uri} (${result.documentId})`
          : `created ${result.uri}`,
      );
      docs.push(result);
    }

    const threadIds: string[] = [];
    const messages: (Result & SendFields)[] = [];
    let worst: Result | undefined;
    let exitCode: ExitCode = EXIT.ok;
    const threads =
      fixture.threads ??
      (fixture.thread
        ? [{ ...fixture.thread, messages: fixture.messages ?? fixture.thread.messages }]
        : []);
    for (const { messages: scripted, draft: useDraft, ...thread } of threads) {
      const created = await createThread(session, {
        project: projectId,
        ...thread,
        work: resolveWork(thread.work),
      });
      const threadId = created.id;
      if (useDraft && thread.work) {
        const workEntry = works.get(thread.work.trim());
        const targetWorkId = workEntry?.id ?? created.workId;
        if (targetWorkId) {
          const existingDraftId = workEntry?.draftId ?? null;
          const draftId = existingDraftId ?? newDraftId();
          const answer = await session.request<SetChatDraftResult>(
            "PUT",
            `${apiThreadPath(threadId)}/draft`,
            {
              commandId: randomUUID(),
              draftId,
              ...(existingDraftId ? {} : { create: true, workId: targetWorkId }),
            },
            { decode: (text) => JSON.parse(text) as SetChatDraftResult },
          );
          if (workEntry && !workEntry.draftId && answer.draftId) {
            workEntry.draftId = answer.draftId;
          }
        }
      }
      threadIds.push(threadId);
      ctx.out.note(`created thread ${threadId}`);
      const progress = ctx.out.progressOnly();
      for (const message of scripted ?? []) {
        const outcome = await sendMessage(session, progress, {
          threadId,
          text: message.text,
          refs: message.refs,
          skills: message.skills,
          ...(message.mock !== undefined ? { mock: message.mock } : {}),
          timeoutMs: message.timeout ? parseDuration(message.timeout, "timeout") : 5 * 60_000,
          full: false,
        });
        messages.push(outcome.result);
        finishResult(progress, outcome);
        if (!worst || outcome.exitCode > exitCode) {
          exitCode = outcome.exitCode;
          worst = outcome.result;
        }
      }
    }

    const terminal = terminalResult("seed", worst ?? { outcome: "complete", reason: null }, {
      projectId,
      docs,
      threadId: threadIds[0] ?? null,
      threadIds,
      works: Object.fromEntries(works),
      messages,
    });
    ctx.out.result(terminal.result, (value) =>
      [
        `project ${value.projectId}`,
        ...value.docs.map((doc) => `doc ${doc.uri} ${doc.documentId}`),
        ...Object.entries(value.works).map(
          ([name, work]) => `work ${work.handle} ${name} (${work.id})`,
        ),
        ...value.threadIds.map((id) => `thread ${id}`),
        ...value.messages.map(
          (message) =>
            `message turn ${message.turnId ?? "?"} ${message.status}${message.error ? `: ${message.error}` : ""}`,
        ),
      ].join("\n"),
    );
    return terminal.exitCode;
  },
};
