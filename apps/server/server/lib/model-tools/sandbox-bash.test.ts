import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { DocumentToolCommand } from "@meridian/agent-edit/integration";
import type { DocumentId, ProjectId, ThreadId, UserId } from "@meridian/contracts";
import type { BashResult } from "@meridian/contracts/threads";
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
import { createSandboxHost, type ToolHandlerContext } from "../../domains/runtime/index.js";
import { createInMemoryObjectStore, createObjectStorageUrl } from "../../domains/storage/index.js";

const mockWriteCommands: DocumentToolCommand[] = [];

vi.mock("./document-tools.js", () => ({
  resolveDocumentAddress: vi.fn(async (_ctx: unknown, _op: string, path: string) => ({
    documentId: `doc:${path}`,
    uri: path,
  })),
  createWriteHandler: vi.fn(() => {
    return async (command: DocumentToolCommand, ctx: ToolHandlerContext) => {
      mockWriteCommands.push(command);
      const result = {
        status: "success",
        path: "path" in command ? command.path : undefined,
        write: { id: `edit:${mockWriteCommands.length}` },
      };
      return {
        modelEdit: {
          status: "committed",
          result: ctx.modelEdit?.render({ output: result }) ?? {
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

const mockTextFiles = new Map<string, { text: string; updatedAt: string }>();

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

function createHarness(options: { subscribed: boolean }) {
  mockWriteCommands.length = 0;
  mockTextFiles.clear();

  const rootDir = mkdtempSync(join(tmpdir(), "sandbox-bash-test-"));
  const objectStore = createInMemoryObjectStore();
  const binaryDocs = new Map<string, BinaryDocRecord>();
  const writeBinaryCalls: { uri: string; options: ContextWriteBinaryOptions }[] = [];

  const sandboxHost = createSandboxHost({
    backend: createUnisolatedLocalBackend({ rootDir }),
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
          documentId: `doc:${p}`,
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
        }));
      }

      for (const dir of dirs) {
        entries.push({ kind: "directory", uri: `${dir}/` });
      }
      return { ok: true, value: { uri, entries } };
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
    execution: { aiWriteMode: "direct" },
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

  const deps = {
    __mockCall: mockCall,
    fileAccess: createAllowAllFileAccess(),
    objectStore,
    sandboxHost,
    isSubscribed: async () => options.subscribed,
    shownLinks: { forDocument: async () => [] },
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
    await sandboxHost.close();
    rmSync(rootDir, { recursive: true, force: true });
  };

  return {
    deps,
    ctx,
    objectStore,
    binaryDocs,
    writeBinaryCalls,
    miniBashRun,
    sandboxHost,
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
    expect(mockWriteCommands).toEqual([
      { command: "create", path: "chapters/ch1.md", content: "Updated chapter one.\n" },
      { command: "create", path: "report.md", content: "Summary\n" },
      { command: "delete", path: "scratch.md" },
    ]);
  });

  it("pulls binary input from objectStore and uploads binary output via objectStore.put + writeBinary", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    // Seed a binary PNG input in objectStore + Space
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

  it("refuses to sync when batch cap (>500 files) is exceeded and names the top-level folder", async () => {
    const h = createHarness({ subscribed: true });
    cleanups.push(h.cleanup);

    const handler = createBashHandler(h.deps);
    const res = (await handler(
      {
        command:
          'node -e \'const fs=require("fs"); fs.mkdirSync("huge_out",{recursive:true}); for(let i=0;i<505;i++) fs.writeFileSync("huge_out/f"+i+".txt","x");\'',
      },
      h.ctx,
    )) as { output: BashResult };

    expect(res.output.exitCode).toBe(0);
    expect(res.output.stderr).toContain("exceeds batch cap");
    expect(res.output.stderr).toContain("huge_out/");
    expect(mockWriteCommands).toHaveLength(0);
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
});
