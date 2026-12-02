import { describe, expect, it, vi } from "vitest";
import { Ok } from "../../../shared/result.js";
import { testWorkHandle } from "../../../test-support/work-handle.js";
import { resolvedWorkAuthority } from "../../projects/domain/work-authority.js";
import {
  bindOwners,
  createOwnerLookup,
  emptyOwnerLookup,
  type WorkOwner,
} from "../owner-lookup.js";
import { type ContextSchemeAdapter, schemeCapabilities } from "../ports/context-adapter.js";
import type { ContextScheme } from "../ports/context-port.js";
import { createContextPortRouter } from "./router.js";

const authority = (workId: string, handle: string) =>
  resolvedWorkAuthority({ workId, workHandle: testWorkHandle(handle) });

function writableAdapter(scheme: ContextScheme): ContextSchemeAdapter {
  return {
    name: scheme,
    capabilities: schemeCapabilities(scheme),
    createTrackedDocument: vi.fn(async (path: string) => Ok({ documentId: "document-new", path })),
    writeBinary: vi.fn(async (path: string) =>
      Ok({ documentId: "binary-new", placement: "live" as const, path }),
    ),
    list: vi.fn(async () => Ok([])),
    tree: {
      sourceId: vi.fn(async () => `${scheme}-source`),
      delete: vi.fn(async () => Ok({ path: "old", documentIds: ["document-old"] })),
    },
  } as unknown as ContextSchemeAdapter;
}

describe("context router owner resolution", () => {
  const PRIMARY_ID = "00000000-0000-4000-8000-000000000001";
  const SIBLING_ID = "00000000-0000-4000-8000-000000000002";

  function workAdapter(workId: string): ContextSchemeAdapter {
    return {
      name: `scratch-${workId}`,
      capabilities: { writable: true, searchable: true, creatable: true },
      read: vi.fn(async () => Ok({ content: workId })),
      write: vi.fn(async (path, markdown) => Ok({ documentId: workId, path, markdown })),
      list: vi.fn(async () =>
        Ok([
          {
            kind: "file" as const,
            path: "notes.md",
            documentId: workId,
            editable: true as const,
            filetype: "markdown" as const,
            schemaType: "document" as const,
          },
        ]),
      ),
    } as unknown as ContextSchemeAdapter;
  }

  const work = (
    handle: string,
    name: string,
    state: "active" | "deleted" = "active",
  ): WorkOwner => ({
    handle: testWorkHandle(handle),
    name,
    state,
    restorableDays: state === "deleted" ? 12 : null,
  });
  const allWorks = [
    work("w1", "Drafting"),
    work("w2", "Second pass"),
    work("w3", "Tea Notes"),
    work("w4", "Gone", "deleted"),
    work("w7", "W2"),
  ];
  const owners = bindOwners(
    createOwnerLookup({
      chats: { byRef: async (_p, ref) => ({ chatId: ref, chatRef: ref, live: ref === "c1" }) },
      lineages: {
        byId: async () => null,
        byRef: async () => null,
        rootForThreadRef: async () => null,
      },
      namedWorkHandle: async () => "w1",
      workByHandle: async (_p, handle) => allWorks.find((owner) => owner.handle === handle) ?? null,
      worksNamed: async () => allWorks.filter((owner) => owner.state !== "deleted"),
      listWorks: async () => allWorks.filter((owner) => owner.state !== "deleted"),
      listChats: async () => [],
    }),
    "project",
  );

  function port() {
    const primary = workAdapter(PRIMARY_ID);
    const sibling = workAdapter(SIBLING_ID);
    const router = createContextPortRouter({
      sources: new Map([
        ["scratch", async () => ({ adapter: primary, authority: authority(PRIMARY_ID, "w1") })],
      ]),
      owners,
      primaryWorkAuthority: authority(PRIMARY_ID, "w1"),
      workAuthorities: new Map([
        [testWorkHandle("w1"), authority(PRIMARY_ID, "w1")],
        [testWorkHandle("w2"), authority(SIBLING_ID, "w2")],
      ]),
      resolveWorkAdapters: (resolved) =>
        new Map([["scratch", resolved.workId === SIBLING_ID ? sibling : primary]]),
    });
    return Object.assign(router, { adapters: [primary, sibling] });
  }

  it("resolves a same-project sibling by handle for both reads and writes", async () => {
    const context = port();
    await expect(context.read(".meridian/works/w2/scratch/notes.md")).resolves.toEqual({
      ok: true,
      value: { content: SIBLING_ID, uri: ".meridian/works/w2/scratch/notes" },
    });
    await expect(context.write(".meridian/works/w2/scratch/notes.md", "revised")).resolves.toEqual({
      ok: true,
      value: {
        documentId: SIBLING_ID,
        uri: ".meridian/works/w2/scratch/notes",
        markdown: "revised",
      },
    });
  });

  it.each([".meridian/works/w4/scratch/notes", ".meridian/works/Tea Notes/scratch/notes"])(
    "does not route an unavailable Work at %s",
    async (uri) => {
      const context = port();
      for (const result of [await context.read(uri), await context.write(uri, "x")]) {
        expect(result).toMatchObject({
          ok: false,
          error: { code: "not_found", message: expect.stringContaining("ls .meridian/works/") },
        });
      }
      for (const adapter of context.adapters) expect(adapter.write).not.toHaveBeenCalled();
    },
  );

  it("lists owners with the handle address first and the label after", async () => {
    const listed = await port().list(".meridian/works/");
    expect(listed).toMatchObject({ ok: true, value: { uri: ".meridian/works" } });
    expect(listed.ok && listed.value.entries[0]).toEqual({
      kind: "directory",
      uri: ".meridian/works/w1/scratch",
      title: "Drafting",
      readonly: false,
    });
  });
});

describe("context router scheme creation capabilities", () => {
  const workId = "00000000-0000-4000-8000-000000000001";

  function createPort() {
    const scratch = writableAdapter("scratch");
    const uploads = writableAdapter("uploads");
    return {
      scratch,
      uploads,
      port: createContextPortRouter({
        sources: new Map([
          ["scratch", { adapter: scratch, authority: authority(workId, "w7") }],
          ["uploads", { adapter: uploads, authority: { kind: "chat", chatRef: "c12" } }],
        ]),
        workAuthorities: new Map([[testWorkHandle("w7"), authority(workId, "w7")]]),
        primaryWorkAuthority: authority(workId, "w7"),
      }),
    };
  }

  it("rejects file creation in uploads with an actionable error", async () => {
    const { port, uploads } = createPort();
    const expectedError = {
      code: "invalid_operation",
      message: expect.stringMatching(/\.meridian\/scratch\/.+authoring space/),
    };

    await expect(
      port.createTrackedDocument(`.meridian/uploads/notes.md`, "notes"),
    ).resolves.toMatchObject({
      ok: false,
      error: expectedError,
    });
    expect(uploads.createTrackedDocument).not.toHaveBeenCalled();
  });

  it("admits only reserved tracked upload identity through the intake seam", async () => {
    const { port, uploads } = createPort();
    await expect(
      port.createTrackedDocument(".meridian/uploads/notes.md", "notes", {
        documentId: "00000000-0000-4000-8000-000000000001",
      }),
    ).resolves.toEqual({
      ok: true,
      value: { documentId: "document-new", uri: ".meridian/chats/c12/uploads/notes" },
    });
    expect(uploads.createTrackedDocument).toHaveBeenCalledWith("notes", "notes", {
      documentId: "00000000-0000-4000-8000-000000000001",
    });
  });
});

it("reads another chat's uploads by handle and refuses a trashed, unknown or Work owner", async () => {
  const own = writableAdapter("uploads");
  const other = writableAdapter("uploads");
  const port = createContextPortRouter({
    sources: new Map([["uploads", { adapter: own, authority: { kind: "chat", chatRef: "c1" } }]]),
    owners: {
      ...bindOwners(emptyOwnerLookup, "project"),
    },
    resolveChatSource: async (ref) =>
      ref === "c2"
        ? { kind: "found", binding: { adapter: other, authority: { kind: "chat", chatRef: "c2" } } }
        : { kind: ref === "c3" ? "unavailable" : "missing" },
    workAuthorities: new Map([[testWorkHandle("w7"), authority("w", "w7")]]),
  });

  await expect(port.list(".meridian/uploads/")).resolves.toMatchObject({
    ok: true,
    value: { uri: ".meridian/chats/c1/uploads" },
  });
  await expect(port.list(".meridian/chats/c2/uploads/")).resolves.toMatchObject({
    ok: true,
    value: { uri: ".meridian/chats/c2/uploads" },
  });
  expect(other.list).toHaveBeenCalledOnce();
  await expect(port.list(".meridian/chats/c3/uploads/")).resolves.toMatchObject({
    ok: false,
    error: { code: "not_found", message: expect.stringContaining("unavailable") },
  });
  await expect(port.list(".meridian/chats/c4/uploads/")).resolves.toMatchObject({
    ok: false,
    error: { code: "not_found" },
  });
  await expect(port.list(".meridian/works/w7/uploads/")).resolves.toMatchObject({
    ok: false,
    error: { code: "not_found", message: expect.stringContaining("ls .meridian/chats/") },
  });
});

it("guards tracked creation by lineage actor", async () => {
  const adapter = writableAdapter("scratch");
  const port = createContextPortRouter({
    sources: new Map(),
    workAuthorities: new Map(),
    resolveLineageSource: async () => ({
      adapter,
      authority: { kind: "lineage", rootThreadRef: "c12" },
    }),
  });
  const uri = ".meridian/chats/c12/scratch/note.md";
  const origin = { type: "human" as const, userId: "writer" };
  await expect(port.createTrackedDocument(uri, "writer", { origin })).resolves.toMatchObject({
    ok: false,
    error: { code: "permission_denied" },
  });
  expect(adapter.createTrackedDocument).not.toHaveBeenCalled();
  await expect(
    port.createTrackedDocument(uri, "agent", {
      origin: { type: "agent", threadId: "thread", turnId: "turn" } as never,
    }),
  ).resolves.toMatchObject({ ok: true });
});
