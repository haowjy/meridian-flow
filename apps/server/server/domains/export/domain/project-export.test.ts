import { createHash } from "node:crypto";
import { posix } from "node:path";
import { Readable } from "node:stream";
import { type CatalogDocument, documentRef } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import { sourcePathOf } from "@meridian/contracts/protocol";
import { mdxCodec, UNSCOPED_DOCUMENT_LINKS } from "@meridian/markup";
import { splitFrontmatter } from "@meridian/markup/frontmatter";
import { createHolderLinkScope, walkLinkOccurrences } from "@meridian/markup/links";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import { strFromU8, unzipSync } from "fflate";
import { describe, expect, it } from "vitest";
import type { ExportDocument } from "../ports/export-snapshot.js";
import { buildExportLayout } from "./export-layout.js";
import { ExportLinkScope } from "./export-link-scope.js";
import { createProjectExport } from "./project-export.js";

const schema = buildDocumentSchema();
const codec = mdxCodec({ schema, export: true });
const ordinary = mdxCodec({ schema });
function uuid(name: string) {
  const h = createHash("md5").update(name).digest("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20)}`;
}
function document(id: string, uri: string, extra: Partial<ExportDocument> = {}): ExportDocument {
  const address = parseToolAddress(uri);
  const source = address && sourcePathOf(address);
  if (!source) throw new Error(`Invalid export fixture: ${uri}`);
  const { scheme, path } = source;
  const name = path.split("/").at(-1) ?? "";
  return {
    id: uuid(id),
    uri,
    path,
    scheme,
    name,
    extension: "",
    fileType: "markdown",
    workId: null,
    workName: null,
    rootThreadId: null,
    chatTitle: null,
    metadata: {},
    storageUrl: null,
    sizeBytes: null,
    ...extra,
  };
}
function fixture() {
  const docs = [
    document("lore", "kb/Lore/Sects"),
    document("X", "kb/X"),
    document("image", "kb/map.png", {
      name: "map",
      extension: "png",
      fileType: "image",
      storageUrl: "object://meridian/assets/map.png",
    }),
    document("x", "kb/x"),
    document("chapter", "manuscript/Chapter", {
      metadata: { properties: { format: "yaml", text: "aliases: [Gate]\n# kept\n" } },
    }),
    document("chat1", ".meridian/chats/c1/scratch/note", {
      path: "note",
      name: "note",
      rootThreadId: "chat1",
      chatTitle: "Chat",
    }),
    document("chat2", ".meridian/chats/c2/scratch/note", {
      path: "note",
      name: "note",
      rootThreadId: "chat2",
      chatTitle: "chat",
    }),
    document("scratch1", ".meridian/works/w1/scratch/note", {
      path: "note",
      name: "note",
      workId: "one",
      workName: "Work",
    }),
    document("scratch2", ".meridian/works/w2/scratch/note", {
      path: "note",
      name: "note",
      workId: "two",
      workName: "work",
    }),
    document("upload1", ".meridian/chats/c1/uploads/file.json", {
      path: "file.json",
      name: "file",
      extension: "json",
      fileType: "json",
      workId: "one",
      workName: "Work",
    }),
    document("upload2", ".meridian/chats/c2/uploads/file.json", {
      path: "file.json",
      name: "file",
      extension: "json",
      fileType: "json",
      workId: "two",
      workName: "work",
    }),
    document("no-upload", ".meridian/chats/c3/uploads/file.json", {
      path: "file.json",
      name: "file",
      extension: "json",
      fileType: "json",
    }),
  ];
  const blocks = [
    schema.node("paragraph", null, [
      schema.text(
        "[[Not a link]] ![[Not an embed]] [ref] [^1] [^2](https://example.com) [[nested [trap](https://example.com)]] [[plain]](https://example.com) ",
      ),
      ...["lore", "x", "X", "upload1", "scratch1"].map((id) =>
        schema.text(id, [
          schema.marks.link!.create({
            href: `/${docs.find((doc) => doc.id === uuid(id))!.uri}`,
            ref: id === "lore" ? `ahead:${uuid("lore-ahead")}` : documentRef(uuid(id)),
          }),
        ]),
      ),
    ]),
    schema.node("image", { src: `asset:${uuid("image")}`, alt: "map" }),
    schema.node(
      "paragraph",
      { path: ">" },
      schema.text("[!warning]- A costly breakthrough\nNot [!note]"),
    ),
    schema.node("paragraph", { path: ">" }, schema.text("[!tip] second paragraph")),
    schema.node("paragraph", null, schema.text("[!note] outside a quote")),
    schema.node("paragraph", null, schema.text("[^1]: The ledger outlives the sect.")),
  ];
  const bytes = new Uint8Array(2 * 1024 * 1024);
  bytes.set([137, 80, 78, 71, 255]);
  const reads: string[] = [];
  let unavailable = false;
  const denied = new Set<string>();
  let afterRead = () => {};
  const ports: Parameters<typeof createProjectExport>[0] = {
    pendingDocuments: {
      async count() {
        return 3;
      },
    },
    snapshot: {
      async read() {
        return {
          documents: docs.map((doc) => ({ ...doc })),
          folders: [],
          sources: [],
          settlements: new Map([[uuid("lore-ahead"), uuid("lore")]]),
        };
      },
    },
    files: {
      async listAccess(_principal, ids) {
        return new Map(
          ids.filter((id) => !denied.has(id)).map((id) => [id, { level: "read" } as never]),
        );
      },
    },
    documents: {
      async readForExport(id, scope) {
        if (unavailable) return { ok: false, error: { code: "not_found", documentId: id } };
        reads.push(id);
        afterRead();
        const holder = createHolderLinkScope(
          {
            uri: docs.find((doc) => doc.id === id)!.uri,
            projectId: "project",
            view: { kind: "live" },
          },
          {
            document(id) {
              const doc = docs.find((doc) => doc.id === id);
              return doc
                ? {
                    documentId: id,
                    uri: doc.uri,
                    projectId: "project",
                    owner: {} as CatalogDocument["owner"],
                    presence: "live",
                    readable: true,
                    nameable: true,
                  }
                : null;
            },
            settlement: () => null,
            documentAt: () => null,
            documentFor: () => null,
            folder: () => null,
            folderAt: () => null,
            assetFor: () => null,
            assetAddress: () => ({ kind: "last", uri: "kb/map.png" }),
          },
        );
        return {
          ok: true,
          value: codec.serialize(
            id === uuid("chapter")
              ? blocks
              : [schema.node("paragraph", null, schema.text("Content"))],
            scope(holder),
          ),
        };
      },
    },
    objects: {
      async getStream() {
        return {
          ok: true,
          value: { stream: Readable.from([bytes]), mimeType: "image/png", sizeBytes: bytes.length },
        };
      },
    },
  };
  return {
    service: createProjectExport(ports),
    replica: () => createProjectExport(ports),
    onRead(callback: () => void) {
      afterRead = callback;
    },
    denied,
    docs,
    blocks,
    bytes,
    reads,
    failReads() {
      unavailable = true;
    },
  };
}
async function entries(stream: AsyncIterable<unknown>) {
  const chunks: Buffer[] = [];
  for await (const chunk of stream) chunks.push(Buffer.from(chunk as Uint8Array));
  return unzipSync(Buffer.concat(chunks));
}
function checkRelativeLinks(files: Record<string, Uint8Array>, excluded: string[] = []) {
  for (const [path, bytes] of Object.entries(files)) {
    if (!path.endsWith(".md")) continue;
    const blocks = ordinary.parse(splitFrontmatter(strFromU8(bytes)).body).blocks;
    for (const {
      attrs: { href },
    } of walkLinkOccurrences(blocks)) {
      if (/^[a-z][a-z0-9+.-]*:/i.test(href) || excluded.includes(href)) continue;
      expect(href, path).not.toMatch(/^\//);
      const target = posix.normalize(
        posix.join(posix.dirname(path), decodeURIComponent(href.split(/[?#]/)[0]!)),
      );
      expect(files[target], `${path} -> ${href}`).toBeDefined();
    }
  }
}
describe("project exports", () => {
  it("serves every download from an independent instance with current grants and content", async () => {
    const { service, replica, denied, docs, blocks, reads } = fixture();
    const options = { scratch: true, uploads: true };
    const proseEntries = (files: Record<string, Uint8Array>) =>
      Object.keys(files).filter(
        (path) => !path.endsWith(".png") && !path.endsWith("meridian-export.json"),
      ).length;
    await service.preview("project", "account", options);
    const other = replica();
    reads.length = 0;
    const first = await entries(await other.download("project", "account", "Serial", options));
    expect(first["Serial/Knowledge/map.png"]).toBeDefined();
    expect(first["Serial/Works/Work/Scratch/note.md"]).toBeDefined();
    expect(JSON.parse(strFromU8(first["Serial/meridian-export.json"]!)).excludedLinks).toBe(0);
    expect(reads).toHaveLength(proseEntries(first));
    checkRelativeLinks(first);

    denied.add(uuid("image"));
    for (const doc of docs.filter((doc) => doc.workId === "one")) denied.add(doc.id);
    blocks.push(
      schema.node(
        "paragraph",
        null,
        schema.text("Later", [
          schema.marks.link!.create({ href: "/kb/Lore/Sects", ref: documentRef(uuid("lore")) }),
        ]),
      ),
    );
    reads.length = 0;
    const second = await entries(await other.download("project", "account", "Serial", options));
    expect(second["Serial/Knowledge/map.png"]).toBeUndefined();
    expect(Object.keys(second).some((path) => path.startsWith("Serial/Works/Work/"))).toBe(false);
    expect(second["Serial/Works/work/Scratch/note.md"]).toBeDefined();
    expect(strFromU8(second["Serial/Manuscript/Chapter.md"]!)).toContain("[Later](");
    expect(JSON.parse(strFromU8(second["Serial/meridian-export.json"]!)).excludedLinks).toBe(3);
    expect(reads).toHaveLength(proseEntries(second));
    checkRelativeLinks(second, [
      "/kb/map.png",
      "/.meridian/chats/c1/uploads/file.json",
      "/.meridian/works/w1/scratch/note",
    ]);

    const again = await entries(await service.download("project", "account", "Serial", options));
    expect(Object.keys(again).sort()).toEqual(Object.keys(second).sort());
  });
  it("stops reading documents once an abandoned preview is aborted", async () => {
    const { service, reads, onRead } = fixture();
    const controller = new AbortController();
    onRead(() => {
      if (reads.length === 2) controller.abort();
    });
    await expect(
      service.preview("project", "account", { scratch: true, uploads: true }, controller.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(reads).toHaveLength(2);
    const aborted = new AbortController();
    aborted.abort();
    reads.length = 0;
    await expect(
      service.preview("project", "account", { scratch: false, uploads: false }, aborted.signal),
    ).rejects.toMatchObject({ name: "AbortError" });
    expect(reads).toHaveLength(0);
  });
  it("counts the outside links in the bytes it streams, not those an earlier preview saw", async () => {
    const { service, blocks } = fixture();
    const options = { scratch: false, uploads: false };
    expect((await service.preview("project", "account", options)).outsideLinks).toEqual({
      count: 2,
      byArea: { scratch: 1, uploads: 1, user: 0, deleted: 0 },
    });
    blocks.push(
      schema.node(
        "paragraph",
        null,
        schema.text("Another", [
          schema.marks.link!.create({
            href: "/.meridian/works/w1/scratch/note",
            ref: documentRef(uuid("scratch1")),
          }),
        ]),
      ),
    );
    const files = await entries(await service.download("project", "account", "Serial", options));
    const text = strFromU8(files["Serial/Manuscript/Chapter.md"]!);
    const outside = walkLinkOccurrences(ordinary.parse(splitFrontmatter(text).body).blocks).filter(
      (link) => /^\/\.meridian\/(?:works|chats)\//.test(link.attrs.href),
    );
    expect(outside).toHaveLength(3);
    expect(JSON.parse(strFromU8(files["Serial/meridian-export.json"]!)).excludedLinks).toBe(
      outside.length,
    );
  });
  it("downloads lossless frontmatter and export-only literals without introducing links", async () => {
    const { service, blocks } = fixture();
    const snapshot = await service.createScope("project", "account", {
      scratch: false,
      uploads: false,
    });
    const chapter = await snapshot.read(uuid("chapter"));
    expect(chapter.filename).toBe("Chapter.md");
    expect(chapter.excludedLinks).toBe(2);
    expect((await snapshot.read(uuid("x"))).filename).toBe("x (2).md");
    const text = strFromU8(Buffer.concat(chapter.chunks as Uint8Array[]));
    expect(text).toContain("---\naliases: [Gate]\n# kept\n---\n");
    expect(text).toContain("[lore](../Knowledge/Lore/Sects.md)");
    expect(text).toContain("[[Not a link]] ![[Not an embed]]");
    expect(text).toContain("\\[ref] [^1] \\[^2]\\(https");
    expect(text).toContain("> [!warning]- A costly breakthrough\n> Not \\[!note]");
    expect(text).toContain("> \\[!tip] second paragraph");
    expect(text).toContain("\n\\[!note] outside a quote\n");
    expect(text).toContain("\n[^1]: The ledger outlives the sect.\n");
    expect(ordinary.serialize(blocks, UNSCOPED_DOCUMENT_LINKS)).not.toContain("[[Not a link]]");
    const parsed = ordinary.parse(splitFrontmatter(text).body).blocks;
    const labels = (nodes: typeof blocks) =>
      walkLinkOccurrences(nodes)
        .filter((link) => link.kind === "link")
        .map((link) => link.label);
    expect(labels(parsed)).toEqual(labels(blocks));
    expect(labels(parsed)).toHaveLength(5);
    expect(parsed.slice(-3).map((node) => node.toJSON())).toEqual(
      blocks.slice(-3).map((node) => node.toJSON()),
    );
  });
  it("streams default and optional vaults with binary integrity and all relative links resolving", async () => {
    const { service, bytes } = fixture();
    const defaults = await service.createScope("project", "account", {
      scratch: false,
      uploads: false,
    });
    const files = await entries(defaults.stream("Serial"));
    expect(Object.keys(files).some((path) => path.includes("/Works/"))).toBe(false);
    expect(files["Serial/Knowledge/X.md"]).toBeDefined();
    expect(files["Serial/Knowledge/x (2).md"]).toBeDefined();
    expect(createHash("sha256").update(files["Serial/Knowledge/map.png"]!).digest("hex")).toBe(
      createHash("sha256").update(bytes).digest("hex"),
    );
    expect(JSON.parse(strFromU8(files["Serial/meridian-export.json"]!)).excludedLinks).toBe(2);
    checkRelativeLinks(files, [
      "/.meridian/chats/c1/uploads/file.json",
      "/.meridian/works/w1/scratch/note",
    ]);
    const full = await service.createScope("project", "account", { scratch: true, uploads: true });
    const all = await entries(full.stream("Serial"));
    for (const path of [
      "Work/Scratch/note.md",
      "work (2)/Scratch/note.md",
      "Work/Uploads/file.json",
      "work (2)/Uploads/file.json",
      "No Work/Uploads/file.json",
      "No Work/Scratch/Chat/note.md",
      "No Work/Scratch/chat (2)/note.md",
    ])
      expect(all[`Serial/Works/${path}`]).toBeDefined();
    expect(JSON.parse(strFromU8(all["Serial/meridian-export.json"]!)).excludedLinks).toBe(0);
    checkRelativeLinks(all);
  });
  it("keeps frozen identities and paths when a target moves during streaming", async () => {
    const { service, docs, reads } = fixture();
    const snapshot = await service.createScope("project", "account", {
      scratch: true,
      uploads: true,
    });
    const stream = snapshot.stream("Serial");
    const iterator = stream[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(reads).not.toContain(uuid("chapter"));
    docs.find((doc) => doc.id === uuid("lore"))!.uri = "~/Moved";
    const files = await entries(
      (async function* () {
        yield first.value;
        while (true) {
          const next = await iterator.next();
          if (next.done) return;
          yield next.value;
        }
      })(),
    );
    expect(files["Serial/Knowledge/Lore/Sects.md"]).toBeDefined();
    checkRelativeLinks(files);
  });
  it("preserves real numbered ZIP and folder names beside case-only twins", () => {
    const zip = (id: string, name: string) =>
      document(id, `kb/${name}.zip`, {
        name,
        extension: "zip",
        fileType: "binary",
        storageUrl: `object://meridian/${id}.zip`,
      });
    const { paths } = buildExportLayout(
      [
        zip("first", "Drop"),
        zip("twin", "drop"),
        zip("numbered", "drop (2)"),
        document("first-folder", "kb/X/note"),
        document("twin-folder", "kb/x/note"),
        document("numbered-folder", "kb/x (2)/note"),
      ],
      { scratch: false, uploads: false },
    );

    expect(paths).toEqual(
      new Map([
        [uuid("first"), "Knowledge/Drop.zip"],
        [uuid("twin"), "Knowledge/drop (3).zip"],
        [uuid("numbered"), "Knowledge/drop (2).zip"],
        [uuid("first-folder"), "Knowledge/X/note.md"],
        [uuid("twin-folder"), "Knowledge/x (3)/note.md"],
        [uuid("numbered-folder"), "Knowledge/x (2)/note.md"],
      ]),
    );
  });

  it("counts case-only folders and reserves portable filenames", () => {
    const { paths, roots } = buildExportLayout(
      [document("one", "kb/Lore/note"), document("two", "kb/lore/note"), document("bad", "kb/CON")],
      { scratch: true, uploads: false },
      [
        {
          uri: ".meridian/works/w3/scratch/",
          scheme: "scratch",
          workId: "empty",
          workName: "Empty Work",
          rootThreadId: null,
          chatTitle: null,
        },
      ],
    );
    expect(roots.get(".meridian/works/w3/scratch/")).toBe("Works/Empty Work/Scratch");
    const holder = createHolderLinkScope(
      { uri: "kb/Lore/note", projectId: "project", view: { kind: "live" } },
      {
        document: () => null,
        documentAt: () => null,
        documentFor: () => null,
        folder: () => null,
        folderAt: () => null,
        settlement: () => null,
        assetAddress: () => null,
        assetFor: () => null,
      },
    );
    const scope = new ExportLinkScope(
      uuid("one"),
      holder,
      paths,
      new Map([[uuid("one"), "kb/Lore/note"]]),
      new Map(),
      roots,
      new Map(),
      () => {
        throw new Error("An included ahead root should spell relatively");
      },
    );
    expect(
      scope.spellLink({
        href: "/.meridian/works/w3/scratch/Future",
        ref: `ahead:${uuid("future")}`,
      }).href,
    ).toBe("../../Works/Empty%20Work/Scratch/Future.md");
    expect(paths.get(uuid("two"))).toBe("Knowledge/lore (2)/note.md");
    expect(paths.get(uuid("bad"))).toBe("Knowledge/_CON.md");
  });
});
