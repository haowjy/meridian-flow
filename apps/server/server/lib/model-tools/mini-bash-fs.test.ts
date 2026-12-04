import { describe, expect, it } from "vitest";
import {
  FlowDocumentFs,
  type FlowEntry,
  type FlowTree,
  type FlowWriteDenial,
  runMiniBash,
} from "./mini-bash-fs.js";

type Seed = Record<string, string | null>;

function fakeTree(seed: Seed, denied: Record<string, FlowWriteDenial> = {}) {
  const reads: string[] = [];
  const entry = (address: string): FlowEntry | null => {
    if (address in seed)
      return seed[address] === null
        ? { kind: "directory" }
        : { kind: "file", documentId: `doc:${address}`, text: true };
    const folder = address === "" || address.endsWith("/") ? address : `${address}/`;
    return Object.keys(seed).some((key) => key.startsWith(folder)) ? { kind: "directory" } : null;
  };
  const tree: FlowTree = {
    async stat(address) {
      return entry(address);
    },
    async list(address) {
      if (entry(address)?.kind !== "directory") return null;
      const folder = address === "" || address.endsWith("/") ? address : `${address}/`;
      const children = new Map<string, FlowEntry>();
      for (const key of Object.keys(seed)) {
        if (!key.startsWith(folder) || key === folder) continue;
        const name = key.slice(folder.length).split("/")[0] as string;
        children.set(name, entry(folder + name) as FlowEntry);
      }
      return children;
    },
    async read(address) {
      reads.push(address);
      return seed[address] ?? "";
    },
    async denial(address) {
      const hit = Object.keys(denied).find((prefix) => address.startsWith(prefix));
      return hit ? (denied[hit] as FlowWriteDenial) : null;
    },
    sameList: (from, to) => from.split("/")[0] === to.split("/")[0],
  };
  return { tree, reads };
}

async function run(seed: Seed, command: string, denied?: Record<string, FlowWriteDenial>) {
  const { tree, reads } = fakeTree(seed, denied);
  const fs = new FlowDocumentFs(tree);
  const result = await runMiniBash(fs, command, {
    signal: new AbortController().signal,
    timeoutMs: 15_000,
  });
  return { ...result, plan: fs.plan(), reads };
}

const SPACE: Seed = {
  "manuscript/Chapter 1": "Kael drew.\nKael ran.\n",
  "manuscript/Chapter 2": "Mira slept.\n",
  "kb/Kael~b21c": '{"name":"Kael","age":19}\n',
  "~/spaces/lore/Map": "north\nsouth\n",
};

describe("FlowDocumentFs", () => {
  it("reads, lists and pipes Space files, home mounts and /tmp without writing", async () => {
    const result = await run(
      SPACE,
      [
        "ls manuscript",
        "wc -l manuscript/*",
        "grep -c Kael 'manuscript/Chapter 1'",
        "awk '{print toupper($1)}' 'manuscript/Chapter 2'",
        "jq -r .name kb/Kael~b21c",
        "sort -r $HOME/spaces/lore/Map > /tmp/map && cat /tmp/map",
      ].join("; "),
    );
    expect(result.stderr).toBe("");
    expect(result.stdout).toBe(
      [
        "Chapter 1",
        "Chapter 2",
        "  2 manuscript/Chapter 1",
        "  1 manuscript/Chapter 2",
        "  3 total",
        "2",
        "MIRA",
        "Kael",
        "south",
        "north",
        "",
      ].join("\n"),
    );
    expect(result.plan).toEqual({ steps: [], writes: [] });
  });

  it("coalesces writes to one document into one final text, reading earlier writes back", async () => {
    const result = await run(
      SPACE,
      "echo a > notes; echo b >> notes; cat notes; sed -i 's/Kael/Ash/g' 'manuscript/Chapter 1'; sed -i 's/ran/fled/' 'manuscript/Chapter 1'",
    );
    expect(result.stdout).toBe("a\nb\n");
    expect(result.plan.writes).toEqual([
      {
        path: "manuscript/Chapter 1",
        text: "Ash drew.\nAsh fled.\n",
        documentId: "doc:manuscript/Chapter 1",
      },
      { path: "notes", text: "a\nb\n", documentId: null },
    ]);
    expect(result.reads.filter((path) => path === "manuscript/Chapter 1")).toHaveLength(1);
  });

  it("replays mkdir and mv in order and writes the moved document at its new path", async () => {
    const result = await run(
      SPACE,
      "mkdir manuscript/archive && mv 'manuscript/Chapter 1' manuscript/archive/ && sed -i 's/drew/sheathed/' 'manuscript/archive/Chapter 1' && ls manuscript",
    );
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toBe("Chapter 2\narchive\n");
    expect(result.plan.steps).toEqual([
      { op: "mkdir", path: "manuscript/archive/" },
      { op: "mv", from: "manuscript/Chapter 1", to: "manuscript/archive/Chapter 1" },
    ]);
    expect(result.plan.writes).toEqual([
      {
        path: "manuscript/archive/Chapter 1",
        text: "Kael sheathed.\nKael ran.\n",
        documentId: "doc:manuscript/Chapter 1",
      },
    ]);
  });

  it("keeps the source of a move between lists, as Flow copies there", async () => {
    const result = await run(SPACE, "mv $HOME/spaces/lore/Map kb/Map && ls kb $HOME/spaces/lore");
    expect(result.exitCode).toBe(0);
    expect(result.stdout).toContain("Map\n");
    expect(result.stdout).toMatch(/spaces\/lore:\nMap/);
    expect(result.plan.steps).toEqual([{ op: "mv", from: "~/spaces/lore/Map", to: "kb/Map" }]);
  });

  it("refuses writes where Flow would, failing the command at once", async () => {
    const result = await run(SPACE, "echo x >> 'manuscript/Chapter 2' && echo after", {
      manuscript: "EACCES",
    });
    expect(result.exitCode).not.toBe(0);
    expect(result.stdout).toBe("");
    expect(result.stderr).toMatch(/[Pp]ermission denied/);
    expect(result.plan).toEqual({ steps: [], writes: [] });

    const mounted = await run(SPACE, "rm $HOME/spaces/lore/Map", { "~/spaces/lore": "EROFS" });
    expect(mounted.exitCode).not.toBe(0);
    expect(mounted.stderr).toMatch(/[Rr]ead-only/);
  });

  it("drops writes that a later rm makes moot", async () => {
    const result = await run(
      SPACE,
      "echo new > draft; rm draft; echo gone > kb/x; rm 'manuscript/Chapter 2'",
    );
    expect(result.exitCode).toBe(0);
    expect(result.plan.steps).toEqual([{ op: "rm", path: "manuscript/Chapter 2" }]);
    expect(result.plan.writes).toEqual([{ path: "kb/x", text: "gone\n", documentId: null }]);
  });

  it("caps long output head and tail, and teaches the dead ends a model hits", async () => {
    const long = await run(SPACE, "seq 1 9000");
    expect(long.stdout.startsWith("1\n2\n")).toBe(true);
    expect(long.stdout.endsWith("8999\n9000\n")).toBe(true);
    expect(long.stdout).toMatch(
      /\[\.\.\. truncated \d+ bytes; narrow the command or pipe through head\/tail \.\.\.\]/,
    );
    expect(long.stdout.length).toBeLessThan(33 * 1024);

    const python = await run(SPACE, "python3 -c 'print(1)'");
    expect(python.exitCode).toBe(127);
    expect(python.hint).toBe("Mini-bash has no native binaries or network.");
    const git = await run(SPACE, "git status");
    expect(git.hint).toBe("Mini-bash has no native binaries or network.");
    expect((await run(SPACE, "nosuchtool")).hint).toBeUndefined();

    const runaway = await run(SPACE, "seq 1 20000");
    expect(runaway.exitCode).not.toBe(0);
    expect(runaway.hint).toBe("Mini-bash caps loops, commands and run time; do less per call.");

    const midway = await run(SPACE, "node x.js; echo next");
    expect(midway.exitCode).toBe(0);
    expect(midway.hint).toBe("Mini-bash has no native binaries or network.");

    const tmp = await run(SPACE, "cat /tmp/notes");
    expect(tmp.hint).toBe("/tmp is cleared between bash calls.");
  });
});
