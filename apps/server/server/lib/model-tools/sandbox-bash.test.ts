import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DocumentToolCommand } from "@meridian/agent-edit/integration";
import type { DocumentId, ProjectId, ThreadId, UserId } from "@meridian/contracts";
import type { BashResult, BashTaskToolResult } from "@meridian/contracts/threads";
import {
  type Sandbox,
  type SandboxBackend,
  SandboxEndedError,
  type SandboxSpec,
} from "@meridian-flow/runtime/sandbox";
import {
  createUnisolatedLocalBackend,
  localSandboxPath,
} from "@meridian-flow/runtime/sandbox/local";
import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  ContextBinaryWriteResult,
  ContextListing,
  ContextPort,
  ContextWriteBinaryOptions,
  FileRef,
} from "../../domains/context/ports/context-port.js";
import { createAllowAllFileAccess } from "../../domains/file-policy/index.js";
import {
  createSandboxHost,
  createSandboxTaskManager,
  type SandboxTaskPolicy,
  type ToolHandlerContext,
} from "../../domains/runtime/index.js";
import { createInMemoryObjectStore, createObjectStorageUrl } from "../../domains/storage/index.js";

const mockTextFiles = new Map<string, { text: string; updatedAt: string; id?: string }>();
const textIdOf = (path: string) => mockTextFiles.get(path)?.id ?? `doc:${path}`;
/** A `name~hex` path names a document by id, as the tree reads it. */
function pathOfWrite(path: string): string {
  const tilde = path.lastIndexOf("~");
  if (tilde < 0) return path;
  const suffix = path.slice(tilde + 1);
  for (const known of mockTextFiles.keys())
    if (textIdOf(known).replaceAll("-", "").toLowerCase().startsWith(suffix)) return known;
  return path;
}
let failWriteForPath: string | null = null;
let writeCounter = 0;

vi.mock("./document-tools.js", () => ({
  resolveDocumentAddress: vi.fn(async (_ctx: unknown, _op: string, path: string) => ({
    documentId: `doc:${path}`,
    uri: path,
  })),
  createWriteHandler: vi.fn(() => {
    return async (command: DocumentToolCommand, ctx: ToolHandlerContext) => {
      const path = "path" in command ? pathOfWrite(command.path) : undefined;
      if (failWriteForPath && path === failWriteForPath) {
        const errResult = { status: "error", message: "simulated write failure" };
        return {
          modelEdit: {
            status: "failed",
            result: ctx.modelEdit?.render({ isError: true, output: errResult }) ?? {
              toolResult: { toolCallId: "x", content: [], result: errResult, isError: true },
            },
          },
        };
      }
      writeCounter += 1;
      const now = `2026-12-15T00:00:${String(writeCounter).padStart(2, "0")}Z`;
      let landedId: string | undefined;
      if (command.command === "create" && typeof command.content === "string" && path) {
        landedId = textIdOf(path);
        mockTextFiles.set(path, { text: command.content, updatedAt: now, id: landedId });
      } else if (command.command === "delete") {
        mockTextFiles.delete(command.path);
      } else if (
        command.command === "move" &&
        command.from &&
        "path" in command.from &&
        typeof command.from.path === "string"
      ) {
        const existing = mockTextFiles.get(command.from.path);
        if (existing) {
          landedId = existing.id ?? `doc:${command.from.path}`;
          mockTextFiles.delete(command.from.path);
          mockTextFiles.set(command.path, {
            text: existing.text,
            updatedAt: now,
            id: landedId,
          });
        }
      }
      const result = {
        status: "success",
        path,
        write: { id: `edit:${writeCounter}` },
      };
      return {
        modelEdit: {
          status: "committed",
          result: ctx.modelEdit?.render({
            output: result,
            ...(landedId ? { metadata: { documentRevisions: [{ documentId: landedId }] } } : {}),
          }) ?? {
            toolResult: { toolCallId: "x", content: [], result },
          },
        },
      };
    };
  }),
  createBinaryWriteHandler: vi.fn((deps: ToolWiringDeps) => {
    return async (
      input: {
        address: string;
        bytes: Uint8Array;
        mimeType: string;
        fileType: "binary" | "image" | "pdf" | "docx";
        documentId?: string;
        mergeSameKind?: boolean;
      },
      call: ToolCall,
      ctx: ToolHandlerContext,
    ) => {
      writeCounter += 1;
      const key = `sandbox/test/${writeCounter}`;
      const put = await deps.objectStore.put(key, input.bytes, input.mimeType);
      if (!put.ok) {
        const errResult = { status: "error", message: put.error.message };
        return {
          modelEdit: {
            status: "failed",
            result: ctx.modelEdit?.render({ isError: true, output: errResult }) ?? {
              toolResult: { toolCallId: "x", content: [], result: errResult, isError: true },
            },
          },
        };
      }
      const storageUrl = createObjectStorageUrl(key);
      const written = await call.context.port.writeBinary(input.address, {
        fileType: input.fileType,
        storageUrl,
        mimeType: input.mimeType,
        sizeBytes: input.bytes.byteLength,
        ...(input.documentId
          ? { documentId: input.documentId }
          : input.mergeSameKind
            ? { mergeSameKind: true }
            : {}),
      });
      if (!written.ok) {
        const errResult = { status: "error", message: written.error.code };
        return {
          modelEdit: {
            status: "failed",
            result: ctx.modelEdit?.render({ isError: true, output: errResult }) ?? {
              toolResult: { toolCallId: "x", content: [], result: errResult, isError: true },
            },
          },
        };
      }
      const result = {
        status: "success",
        path: written.value.uri || input.address,
        write: { id: `edit:${writeCounter}` },
        destination: written.value.placement,
      };
      return {
        modelEdit: {
          status: "committed",
          result: ctx.modelEdit?.render({
            output: result,
            metadata: {
              documentRevisions: [{ documentId: written.value.documentId }],
              storageUrl,
            },
          }) ?? {
            toolResult: { toolCallId: "x", content: [], result },
          },
        },
      };
    };
  }),
}));

vi.mock("./file-access.js", () => ({
  documentGrant: vi.fn(async () => ({ level: "edit", destination: { kind: "live" } })),
  agentPrincipal: vi.fn(async () => ({ kind: "agent", userId: "user-1" })),
}));

vi.mock("./read-document.js", () => ({
  readDocument: vi.fn(async (_deps: unknown, _grant: unknown, resolved: { uri: string }) => {
    const file = mockTextFiles.get(resolved.uri);
    if (!file) return { isError: true, result: { message: "not found" } };
    return {
      isError: false,
      text: file.text,
      frontier: { documentId: `doc:${resolved.uri}`, version: "v1" },
    };
  }),
}));

vi.mock("./tool-context.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./tool-context.js")>();
  return {
    ...actual,
    resolveToolCall: vi.fn(async (deps: { __mockCall?: unknown }) => deps.__mockCall),
  };
});

import { createBashHandler } from "./mini-bash.js";
import { createBashTaskHandler } from "./sandbox-bash.js";
import type { ToolCall, ToolWiringDeps } from "./tool-context.js";

const WRITER_ID = "writer-1" as UserId;
const THREAD_ID = "thread-1" as ThreadId;
const PROJECT_ID = "project-1" as ProjectId;

interface BinaryDocRecord {
  documentId: string;
  uri: string;
  storageUrl: string;
  mimeType: string;
  sizeBytes: number;
  updatedAt: string;
}

function testSpecForWriter(writerId: UserId): SandboxSpec {
  return {
    name: `test-${writerId}`,
    image: "ghcr.io/haowjy/meridian-writer-distro:2",
    cpu: 2,
    memoryMiB: 2048,
    network: { kind: "internet" },
    workdir: "/workspaces",
  };
}

function createHarness(options: {
  subscribed: boolean;
  failBinaryUpload?: boolean;
  taskPolicy?: Partial<SandboxTaskPolicy>;
  wrapBackend?: (backend: SandboxBackend) => SandboxBackend;
}) {
  mockTextFiles.clear();
  failWriteForPath = null;
  writeCounter = 0;

  const rootDir = mkdtempSync(join(tmpdir(), "sandbox-bash-test-"));
  const baseStore = createInMemoryObjectStore();
  const objectStore = options.failBinaryUpload
    ? {
        get: baseStore.get.bind(baseStore),
        delete: baseStore.delete.bind(baseStore),
        put: vi.fn(async () => ({
          ok: false as const,
          error: { code: "storage_error" as const, message: "simulated objectStore failure" },
        })),
      }
    : baseStore;
  const binaryDocs = new Map<string, BinaryDocRecord>();
  const writeBinaryCalls: { uri: string; options: ContextWriteBinaryOptions }[] = [];

  const baseBackend = createUnisolatedLocalBackend({ rootDir });
  const sandboxHost = createSandboxHost({
    backend: options.wrapBackend ? options.wrapBackend(baseBackend) : baseBackend,
    specForWriter: testSpecForWriter,
    resolveExecPath: (sandbox, sandboxPath) => localSandboxPath(rootDir, sandbox.id, sandboxPath),
  });

  const port = {
    async list(uri = "/"): Promise<{ ok: true; value: ContextListing }> {
      const prefix = uri === "/" || uri === "" ? "" : `${uri.replace(/\/$/, "")}/`;
      const dirs = new Set<string>();
      const entries: ContextListing["entries"] = [];

      const consider = (
        fullPath: string,
        buildEntry: (path: string) => ContextListing["entries"][number],
      ) => {
        if (!fullPath.startsWith(prefix)) return;
        const rest = fullPath.slice(prefix.length);
        const slash = rest.indexOf("/");
        if (slash !== -1) {
          dirs.add(prefix + rest.slice(0, slash));
        } else if (rest.length > 0) {
          entries.push(buildEntry(fullPath));
        }
      };

      for (const [path, file] of mockTextFiles) {
        consider(path, (p) => ({
          kind: "file",
          editable: true,
          uri: p,
          documentId: textIdOf(p),
          filetype: "markdown",
          schemaType: "document",
          updatedAt: file.updatedAt,
          sizeBytes: Buffer.byteLength(file.text),
        }));
      }

      for (const [path, bin] of binaryDocs) {
        consider(path, (p) => ({
          kind: "file",
          editable: false,
          uri: p,
          documentId: bin.documentId,
          fileType: "binary",
          mimeType: bin.mimeType,
          updatedAt: bin.updatedAt,
          sizeBytes: bin.sizeBytes,
          storageUrl: bin.storageUrl,
        }));
      }

      for (const dir of dirs) {
        entries.push({ kind: "directory", uri: `${dir}/` });
      }
      return { ok: true, value: { uri, entries } };
    },

    async readTree<T>(
      _area: string,
      input: { read: (scope: unknown) => T },
    ): Promise<{ ok: true; value: T }> {
      const nodes = new Map<string, object>();
      const place = (path: string, id: string, kind: string) => {
        const names = path.split("/");
        let parent = "ROOT";
        names.forEach((name, index) => {
          const last = index === names.length - 1;
          const nodeId = last ? id : `dir:${names.slice(0, index + 1).join("/")}`;
          nodes.set(nodeId, {
            id: nodeId,
            kind: last ? kind : "folder",
            name,
            parent,
            trashed: false,
            purged: false,
          });
          parent = nodeId;
        });
      };
      for (const path of mockTextFiles.keys()) place(path, textIdOf(path), "document");
      for (const [path, bin] of binaryDocs) place(path, bin.documentId, "file");
      const writer = { view: () => ({ nodes }) };
      return { ok: true, value: input.read({ list: "list", root: "ROOT", view: {}, writer }) };
    },

    async stat(
      uri: string,
    ): Promise<
      { ok: true; value: FileRef } | { ok: false; error: { code: "not_found"; uri: string } }
    > {
      const bin = binaryDocs.get(uri);
      if (bin) {
        return {
          ok: true,
          value: {
            kind: "binary",
            uri,
            documentId: bin.documentId,
            fileType: "binary",
            extension: uri.slice(uri.lastIndexOf(".") + 1),
            storageUrl: bin.storageUrl,
            mimeType: bin.mimeType,
            sizeBytes: bin.sizeBytes,
            updatedAt: bin.updatedAt,
          },
        };
      }
      return { ok: false, error: { code: "not_found", uri } };
    },

    async writeBinary(
      uri: string,
      opts: ContextWriteBinaryOptions,
    ): Promise<{ ok: true; value: ContextBinaryWriteResult }> {
      writeBinaryCalls.push({ uri, options: opts });
      const documentId = `bin:${uri}`;
      binaryDocs.set(uri, {
        documentId,
        uri,
        storageUrl: opts.storageUrl,
        mimeType: opts.mimeType,
        sizeBytes: opts.sizeBytes,
        updatedAt: new Date().toISOString(),
      });
      return { ok: true, value: { uri, documentId, placement: "live" } };
    },
  } as unknown as ContextPort;

  const mockCall = {
    execution: { draftId: null },
    principal: { kind: "agent", userId: WRITER_ID },
    context: {
      port,
      resolution: {
        thread: { id: THREAD_ID, userId: WRITER_ID, projectId: PROJECT_ID },
      },
    },
  } as unknown as ToolCall;

  const miniBashRun = vi.fn(async () => ({
    run: { exitCode: 0, stdout: "mini-bash-ran\n", stderr: "" },
    plan: { steps: [], writes: [], deletes: [] },
  }));

  const blockUpdates: { result: BashResult; terminal: boolean }[] = [];
  const wakes: { text: string; idempotencyKey: string }[] = [];
  const sandboxTaskManager = createSandboxTaskManager({
    ...(options.taskPolicy ? { policy: options.taskPolicy } : {}),
    updateToolResultBlock: async ({ result, terminal }) => {
      blockUpdates.push({ result, terminal });
    },
    enqueueSystemUpdate: async ({ text, idempotencyKey }) => {
      wakes.push({ text, idempotencyKey });
    },
  });

  const deps = {
    __mockCall: mockCall,
    fileAccess: createAllowAllFileAccess(),
    objectStore,
    sandboxHost,
    sandboxTaskManager,
    isSubscribed: async () => options.subscribed,
    shownLinks: { forDocument: async () => [] },
    agentRevisions: { readThreadBinding: async () => null },
    bashRunner: { run: miniBashRun },
  } as unknown as ToolWiringDeps;

  const ctx = {
    threadId: THREAD_ID,
    turnId: "turn-1",
    toolCallId: "tc-1",
    signal: new AbortController().signal,
    responseIdentity: { modelResponseId: "resp-1" },
  } as unknown as ToolHandlerContext;

  const cleanup = async () => {
    await sandboxTaskManager.close();
    await sandboxHost.close();
    rmSync(rootDir, { recursive: true, force: true });
  };

  return {
    deps,
    ctx,
    objectStore: baseStore,
    binaryDocs,
    writeBinaryCalls,
    miniBashRun,
    sandboxHost,
    sandboxTaskManager,
    blockUpdates,
    wakes,
    cleanup,
  };
}

describe("sandbox-bash", () => {
  const cleanups: (() => Promise<void>)[] = [];

  afterEach(async () => {
    while (cleanups.length > 0) {
      await cleanups.pop()?.();
    }
  });

  it("syncs text create, edit, and delete with Undo receipts", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    mockTextFiles.set("chapters/ch1.md", {
      text: "Hello chapter one.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });
    mockTextFiles.set("scratch.md", {
      text: "Delete me.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });

    const handler = createBashHandler(h.deps);
    const res = (await handler(
      {
        command:
          'printf "Updated chapter one.\\n" > chapters/ch1.md && printf "Summary\\n" > report.md && rm scratch.md',
      },
      h.ctx,
    )) as { output: BashResult };

    expect(res.output.exitCode).toBe(0);
    expect(res.output.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          change: "edited",
          path: "chapters/ch1.md",
          edit: expect.any(String),
        }),
        expect.objectContaining({ change: "created", path: "report.md", edit: expect.any(String) }),
        expect.objectContaining({
          change: "deleted",
          path: "scratch.md",
          edit: expect.any(String),
        }),
      ]),
    );
    expect(mockTextFiles.get("chapters/ch1.md")?.text).toBe("Updated chapter one.\n");
    expect(mockTextFiles.get("report.md")?.text).toBe("Summary\n");
    expect(mockTextFiles.has("scratch.md")).toBe(false);
  });

  it("does NOT delete Space docs inside ignored folders (build/, .notes/) on a no-op command", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    mockTextFiles.set("build/magic.md", {
      text: "Worldbuilding magic rules.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });
    mockTextFiles.set(".notes/idea.md", {
      text: "Secret plot twist.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });

    const handler = createBashHandler(h.deps);
    const res = (await handler({ command: "echo hi" }, h.ctx)) as { output: BashResult };

    expect(res.output.exitCode).toBe(0);
    expect(res.output.files).toEqual([]);
    expect(mockTextFiles.has("build/magic.md")).toBe(true);
    expect(mockTextFiles.has(".notes/idea.md")).toBe(true);
  });

  it("does NOT delete existing Space docs when .flowignore matches them", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    mockTextFiles.set("drafts/ch1.md", {
      text: "Chapter 1 draft.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });

    const handler = createBashHandler(h.deps);
    const res = (await handler({ command: "printf 'drafts/\\n' > .flowignore" }, h.ctx)) as {
      output: BashResult;
    };

    expect(res.output.exitCode).toBe(0);
    expect(res.output.files.some((f) => f.change === "deleted")).toBe(false);
    expect(mockTextFiles.has("drafts/ch1.md")).toBe(true);
  });

  it("emits a move (not create+delete) for mv ch1.md chapter-01.md", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    mockTextFiles.set("ch1.md", {
      text: "Original chapter one.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });

    const handler = createBashHandler(h.deps);
    const res = (await handler({ command: "mv ch1.md chapter-01.md" }, h.ctx)) as {
      output: BashResult;
    };

    expect(res.output.exitCode).toBe(0);
    expect(mockTextFiles.has("ch1.md")).toBe(false);
    expect(mockTextFiles.get("chapter-01.md")?.text).toBe("Original chapter one.\n");
    expect(res.output.files).toEqual([
      expect.objectContaining({ change: "moved", path: "chapter-01.md", from: "ch1.md" }),
    ]);
  });

  it("does NOT delete a tracked file replaced by a symlink", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    mockTextFiles.set("ch1.md", {
      text: "Chapter 1.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });
    mockTextFiles.set("other.md", {
      text: "Other.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });

    const handler = createBashHandler(h.deps);
    const res = (await handler({ command: "ln -sf other.md ch1.md" }, h.ctx)) as {
      output: BashResult;
    };

    expect(res.output.exitCode).toBe(0);
    expect(res.output.files.some((f) => f.change === "deleted")).toBe(false);
    expect(mockTextFiles.has("ch1.md")).toBe(true);
  });

  it("keeps refused batch-cap edits unsynced so they sync on the next call once fixed", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    mockTextFiles.set("ch1.md", {
      text: "Before.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });

    const handler = createBashHandler(h.deps);
    const first = (await handler(
      {
        command:
          'printf "After.\\n" > ch1.md && node -e \'const fs=require("fs"); fs.mkdirSync("huge_out",{recursive:true}); for(let i=0;i<505;i++) fs.writeFileSync("huge_out/f"+i+".txt","x");\'',
      },
      h.ctx,
    )) as { output: BashResult };

    expect(first.output.exitCode).toBe(0);
    expect(first.output.stderr).toContain("exceeds batch cap");
    expect(first.output.stderr).toContain("huge_out/");
    expect(first.output.files).toEqual([]);
    expect(mockTextFiles.get("ch1.md")?.text).toBe("Before.\n");

    // Next call ignores huge_out/ via .flowignore — the earlier ch1.md edit must still sync!
    const second = (await handler({ command: "printf 'huge_out/\\n' > .flowignore" }, h.ctx)) as {
      output: BashResult;
    };

    expect(second.output.exitCode).toBe(0);
    expect(mockTextFiles.get("ch1.md")?.text).toBe("After.\n");
  });

  it("keeps failed text writes unsynced so they retry on the next call", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    mockTextFiles.set("ch1.md", {
      text: "Before.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });

    failWriteForPath = "ch1.md";
    const handler = createBashHandler(h.deps);
    const first = (await handler({ command: 'printf "After.\\n" > ch1.md' }, h.ctx)) as {
      output: BashResult;
    };

    expect(first.output.files).toEqual([
      expect.objectContaining({
        change: "edited",
        path: "ch1.md",
        failed: "simulated write failure",
      }),
    ]);

    // Clear failure and run a no-op command — ch1.md must still sync!
    failWriteForPath = null;
    const second = (await handler({ command: "true" }, h.ctx)) as { output: BashResult };

    expect(second.output.files).toEqual([
      expect.objectContaining({ change: "edited", path: "ch1.md", edit: expect.any(String) }),
    ]);
    expect(mockTextFiles.get("ch1.md")?.text).toBe("After.\n");
  });

  it("writes a 2.5 MB UTF-8 text file as text, not as a stored file or a refusal", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    const handler = createBashHandler(h.deps);
    const res = (await handler(
      {
        command:
          'node -e \'require("fs").writeFileSync("giant.md", "a".repeat(2.5 * 1024 * 1024))\'',
      },
      h.ctx,
    )) as { output: BashResult };

    expect(res.output.exitCode).toBe(0);
    expect(h.writeBinaryCalls).toHaveLength(0);
    expect(res.output.files).toEqual([
      expect.objectContaining({ change: "created", path: "giant.md" }),
    ]);
    expect(res.output.files[0]).not.toHaveProperty("failed");
  });

  it("holds back pending deletes when a binary upload fails", async () => {
    const h = createHarness({ subscribed: true, failBinaryUpload: true });
    cleanups.push(h.cleanup);

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    await h.objectStore.put("incoming/cover.png", pngBytes, "image/png");
    h.binaryDocs.set("cover.png", {
      documentId: "doc:cover.png" as DocumentId,
      uri: "cover.png",
      storageUrl: createObjectStorageUrl("incoming/cover.png"),
      mimeType: "image/png",
      sizeBytes: pngBytes.byteLength,
      updatedAt: "2026-12-15T00:00:00Z",
    });

    const handler = createBashHandler(h.deps);
    // Copy to new file (new inode) and delete old file — binary upload fails, so delete MUST be held back!
    const res = (await handler(
      { command: "cp cover.png art-cover.png && rm cover.png" },
      h.ctx,
    )) as { output: BashResult };

    expect(res.output.exitCode).toBe(0);
    expect(h.binaryDocs.has("cover.png")).toBe(true);
    expect(res.output.files).toEqual([
      expect.objectContaining({
        change: "created",
        path: "art-cover.png",
        failed: "simulated objectStore failure",
      }),
      expect.objectContaining({
        change: "deleted",
        path: "cover.png",
        failed: "not deleted, as an earlier change failed",
      }),
    ]);
  });

  it("pulls binary input from objectStore and uploads binary output", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    const pngBytes = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    await h.objectStore.put("incoming/cover.png", pngBytes, "image/png");
    h.binaryDocs.set("assets/cover.png", {
      documentId: "doc:assets/cover.png" as DocumentId,
      uri: "assets/cover.png",
      storageUrl: createObjectStorageUrl("incoming/cover.png"),
      mimeType: "image/png",
      sizeBytes: pngBytes.byteLength,
      updatedAt: "2026-12-15T00:00:00Z",
    });

    const handler = createBashHandler(h.deps);
    const res = (await handler(
      {
        command:
          "test -f assets/cover.png && mkdir -p exports && cp assets/cover.png exports/book.epub && wc -c < assets/cover.png",
      },
      h.ctx,
    )) as { output: BashResult };

    expect(res.output.exitCode).toBe(0);
    expect(res.output.stdout.trim()).toBe(String(pngBytes.byteLength));
    expect(h.writeBinaryCalls).toHaveLength(1);
    expect(h.writeBinaryCalls[0]?.uri).toBe("exports/book.epub");
    expect(h.writeBinaryCalls[0]?.options.sizeBytes).toBe(pngBytes.byteLength);
    expect(res.output.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ change: "created", path: "exports/book.epub" }),
      ]),
    );
    expect(h.binaryDocs.get("exports/book.epub")?.sizeBytes).toBe(pngBytes.byteLength);

    // Second call: unchanged binaries produce no spurious re-uploads.
    const second = (await handler({ command: "echo ok" }, h.ctx)) as { output: BashResult };
    expect(second.output.files).toEqual([]);
  });

  it("ignores .git, node_modules, .venv, and .flowignore entries", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    const handler = createBashHandler(h.deps);
    const res = (await handler(
      {
        command: [
          "mkdir -p .git node_modules/pkg .venv/lib scratch_out",
          "echo ignored > .git/HEAD",
          "echo ignored > node_modules/pkg/index.js",
          "echo ignored > .venv/lib/site.py",
          "printf 'scratch_out/\\n' > .flowignore",
          "echo ignored > scratch_out/temp.txt",
          "echo keep > kept.md",
        ].join(" && "),
      },
      h.ctx,
    )) as { output: BashResult };

    expect(res.output.exitCode).toBe(0);
    const paths = res.output.files.map((f) => f.path);
    expect(paths).toContain("kept.md");
    expect(paths).not.toContain(".git/HEAD");
    expect(paths).not.toContain("node_modules/pkg/index.js");
    expect(paths).not.toContain(".venv/lib/site.py");
    expect(paths).not.toContain("scratch_out/temp.txt");
  });

  it("falls back to mini-bash for free-tier writers without waking the sandbox", async () => {
    const h = createHarness({ subscribed: false });
    cleanups.push(h.cleanup);

    const openSpy = vi.spyOn(h.sandboxHost, "openChat");
    const handler = createBashHandler(h.deps);
    const res = (await handler({ command: "echo hi", timeoutMs: 120_000 }, h.ctx)) as {
      output: BashResult;
    };

    expect(openSpy).not.toHaveBeenCalled();
    expect(h.miniBashRun).toHaveBeenCalledOnce();
    // timeoutMs clamped to 30_000 for mini-bash
    expect(h.miniBashRun).toHaveBeenCalledWith(
      expect.anything(),
      "echo hi",
      expect.objectContaining({ timeoutMs: 30_000 }),
    );
    expect(res.output.stdout).toBe("mini-bash-ran\n");
  });

  it("does not clobber an unsynced local edit when the writer updates the same Space doc", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    mockTextFiles.set("ch1.md", {
      text: "Before.\n",
      updatedAt: "2026-12-15T00:00:00Z",
    });

    failWriteForPath = "ch1.md";
    const handler = createBashHandler(h.deps);
    await handler({ command: 'printf "AgentEdit\\n" > ch1.md' }, h.ctx);

    // Writer edits ch1.md in Space while the agent's edit is still unsynced.
    mockTextFiles.set("ch1.md", {
      text: "WriterEdit\n",
      updatedAt: "2026-12-15T00:05:00Z",
    });
    failWriteForPath = null;

    const second = (await handler({ command: "cat ch1.md" }, h.ctx)) as { output: BashResult };
    expect(second.output.stdout).toBe("AgentEdit\n");
    expect(second.output.files).toEqual([
      expect.objectContaining({ change: "edited", path: "ch1.md", edit: expect.any(String) }),
    ]);
    expect(mockTextFiles.get("ch1.md")?.text).toBe("AgentEdit\n");
  });

  it("detaches a background command, syncs Space files on completion, fires wake, and works with bash_task", async () => {
    const h = createHarness({
      subscribed: true,
      taskPolicy: { streamFlushIntervalMs: 50 },
    });
    cleanups.push(h.cleanup);

    const bash = createBashHandler(h.deps);
    const bashTask = createBashTaskHandler(h.deps);

    const started = (await bash(
      {
        command: 'echo "working" && sleep 0.2 && printf "bg-result\\n" > bg-out.md && echo "done"',
        background: true,
      },
      h.ctx,
    )) as { output: BashResult };

    expect(started.output.task?.status).toBe("running");
    expect(started.output.task?.monitor).toBe(true);
    const taskId = started.output.task?.id;
    expect(taskId).toBeTruthy();

    const waited = (await bashTask({ taskId, action: "wait", waitMs: 5_000 }, h.ctx)) as {
      output: BashTaskToolResult;
    };

    expect(waited.output.status).toBe("completed");
    expect(waited.output.exitCode).toBe(0);
    expect(waited.output.stdoutTail).toContain("done");
    expect(waited.output.files).toEqual([
      expect.objectContaining({ change: "created", path: "bg-out.md" }),
    ]);
    expect(mockTextFiles.get("bg-out.md")?.text).toBe("bg-result\n");
    expect(h.blockUpdates.at(-1)?.terminal).toBe(true);
    expect(h.blockUpdates.at(-1)?.result.task?.status).toBe("completed");
    expect(h.wakes).toHaveLength(1);
    expect(h.wakes[0]?.text).toContain("bg-out.md");
  });

  it("serializes sync state cleanly across concurrent bash calls in the same chat", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    const bash = createBashHandler(h.deps);
    const [first, second] = (await Promise.all([
      bash({ command: 'printf "one\\n" > concurrent-a.md' }, { ...h.ctx, toolCallId: "tc-a" }),
      bash({ command: 'printf "two\\n" > concurrent-b.md' }, { ...h.ctx, toolCallId: "tc-b" }),
    ])) as [{ output: BashResult }, { output: BashResult }];

    expect(first.output.exitCode).toBe(0);
    expect(second.output.exitCode).toBe(0);
    expect(mockTextFiles.get("concurrent-a.md")?.text).toBe("one\n");
    expect(mockTextFiles.get("concurrent-b.md")?.text).toBe("two\n");
  });

  it("retries once on a fresh sandbox when SandboxEndedError fires before output, and does not retry after output", async () => {
    let creates = 0;
    let failedOnce = false;
    const h = createHarness({
      subscribed: true,
      wrapBackend: (base) => ({
        list: base.list.bind(base),
        async create(spec, signal) {
          creates += 1;
          const real = await base.create(spec, signal);
          const wrapped: Sandbox = {
            ...real,
            exitCode: () => real.exitCode(),
            destroy: (opts) => real.destroy(opts),
            writeFile: (path, bytes, sig) => real.writeFile(path, bytes, sig),
            readFile: (path, opts) => real.readFile(path, opts),
            listDirectory: (path, opts) => real.listDirectory(path, opts),
            async *exec(request, sig) {
              if (!failedOnce && request.command.includes("echo recovered")) {
                failedOnce = true;
                throw new SandboxEndedError("sandbox vanished before start");
              }
              yield* real.exec(request, sig);
            },
          };
          return wrapped;
        },
      }),
    });
    cleanups.push(h.cleanup);

    const bash = createBashHandler(h.deps);
    const recovered = (await bash({ command: "echo recovered" }, h.ctx)) as {
      output: BashResult;
    };
    expect(recovered.output.exitCode).toBe(0);
    expect(recovered.output.stdout).toBe("recovered\n");
    expect(creates).toBe(2);

    // After output has started, SandboxEndedError must not trigger a retry.
    let midCreates = 0;
    const h2 = createHarness({
      subscribed: true,
      wrapBackend: (base) => ({
        list: base.list.bind(base),
        async create(spec, signal) {
          midCreates += 1;
          const real = await base.create(spec, signal);
          const wrapped: Sandbox = {
            ...real,
            exitCode: () => real.exitCode(),
            destroy: (opts) => real.destroy(opts),
            writeFile: (path, bytes, sig) => real.writeFile(path, bytes, sig),
            readFile: (path, opts) => real.readFile(path, opts),
            listDirectory: (path, opts) => real.listDirectory(path, opts),
            async *exec(request, sig) {
              if (request.command.includes("echo partial")) {
                yield { type: "stdout", data: "partial\n" };
                throw new SandboxEndedError("sandbox died mid-command");
              }
              yield* real.exec(request, sig);
            },
          };
          return wrapped;
        },
      }),
    });
    cleanups.push(h2.cleanup);

    const bash2 = createBashHandler(h2.deps);
    const mid = (await bash2({ command: "echo partial" }, h2.ctx)) as { output: BashResult };
    expect(midCreates).toBe(1);
    expect(mid.output.stdout).toBe("partial\n");
    expect(mid.output.stderr).toContain("sandbox died mid-command");
  });
});
