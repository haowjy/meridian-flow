import { documentFilenameAt, idHex, readSegment } from "@meridian/contracts/protocol";
import { describe, expect, it } from "vitest";
import { Ok } from "../../../../shared/result.js";
import { createResultAwareCommandExecutor } from "../../context/result-aware-command-executor.js";
import type { AdapterFault } from "../../ports/context-adapter.js";
import { createPlacement } from "./placement.js";
import type { SourceTree } from "./tree-writes.js";

const PROSE = "0f0f0f0f-0000-4000-8000-000000000001";
const IMAGE = "0f0f0f0f-0000-4000-8000-000000000002";

function placementOver() {
  const nodes = [
    { id: PROSE, kind: "document" as const, filetype: "markdown", name: "report", bytes: "" },
    { id: IMAGE, kind: "file" as const, name: "cover.png", bytes: "old" },
  ];
  const find = (leaf: string) => {
    const { name, suffix } = readSegment(leaf);
    return nodes.find((node) =>
      suffix === undefined ? node.name === name : idHex(node.id).startsWith(suffix),
    );
  };
  const tree = {
    async find(_target, _dir, leaf) {
      const node = find(leaf);
      return node ? { ...node, path: `book/${node.name}` } : null;
    },
    async create(_target, input) {
      const id = `0f0f0f0f-0000-4000-8000-00000000000${nodes.length + 1}`;
      nodes.push({
        id,
        kind: "document",
        filetype: input.filetype ?? "",
        name: input.filename,
        bytes: "",
      });
      return Ok({
        id,
        record: "r",
        folders: [],
        name: input.filename,
        path: ["book", input.filename],
      });
    },
    async replace(_target, id, blob) {
      const node = nodes.find((each) => each.id === id && each.kind === "file");
      if (!node) return Ok(null);
      node.bytes = blob.storageKey;
      return Ok({ id, record: "r", path: `book/${node.name}` });
    },
  } as Pick<SourceTree, "find" | "create" | "replace"> as SourceTree;
  const placement = createPlacement(
    { kind: "live" },
    {
      tree,
      executor: createResultAwareCommandExecutor<AdapterFault>({
        transaction: { run: (operation) => operation({ draft: null }) },
        serializeThroughCallbacks: false,
      }),
      documentSync: {} as never,
      scheme: "space",
    },
  );
  const program = (path: string) => {
    const parsed = documentFilenameAt({ mount: { kind: "space" }, path }, { arrival: "program" });
    if (!parsed.ok) throw new Error(parsed.error.message);
    return placement.ensureTracked(path, {
      arrival: "program",
      mergeSameKind: true,
      parsedFilename: parsed.value,
    });
  };
  return { nodes, placement, program };
}

describe("a program's create at a name the Space holds", () => {
  it("merges only into a node of its own kind, and a `~id` address names its node", async () => {
    const { nodes, placement, program } = placementOver();

    const text = await program("book/report");
    expect(text).toMatchObject({ ok: true, value: { created: true } });
    expect(nodes.filter((node) => node.name === "report")).toHaveLength(2);

    expect(await program("book/report.md")).toMatchObject({
      ok: true,
      value: { documentId: PROSE, created: false },
    });
    expect(await program(`book/report~${idHex(PROSE)}`)).toMatchObject({
      ok: true,
      value: { documentId: PROSE, created: false },
    });

    const png = await placement.writeBinary("book/cover.png", {
      mergeSameKind: true,
      fileType: "image",
      storageUrl: "new",
      mimeType: "image/png",
      sizeBytes: 3,
      filename: { name: "cover", extension: "png" },
    });
    expect(png).toMatchObject({ ok: true, value: { documentId: IMAGE } });
    expect(nodes.find((node) => node.id === IMAGE)?.bytes).toBe("new");
  });
});
