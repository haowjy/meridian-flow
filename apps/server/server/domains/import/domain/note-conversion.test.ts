import { readFileSync } from "node:fs";
import { join } from "node:path";
import { mdxCodec } from "@meridian/markup";
import { walkLinkOccurrences } from "@meridian/markup/links";
import { splitFrontmatter } from "@meridian/markup/wikilinks";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import { describe, expect, it } from "vitest";
import { createLinkIndex, type ImportLinkCandidate } from "./link-index.js";
import { type ConvertedNote, convertNote, respell } from "./note-conversion.js";

const root = new URL("../__fixtures__/notes-folder/", import.meta.url).pathname;
function candidate(
  path: string,
  aliases: string[] = [],
  uri = `kb/vault/${path.replace(/\.txt$/i, ".md")}`,
): ImportLinkCandidate {
  return {
    id: path,
    path,
    uri,
    rootId: 0,
    aliases,
    kind: path.endsWith(".png") ? "binary" : "note",
    filetype: path.endsWith(".png") ? "image" : "markdown",
  };
}
const paths = [
  "Chapters/Chapter 1 - The Gate.md",
  "Chapters/Ch 2.md",
  "Chapters/Chapter 3 - Ash.txt",
  "Chapters/Sects and Clans.md",
  "Characters/Lin Feng.md",
  "Lore/Cultivation Realms.md",
  "Lore/Sects.md",
  "Lore/Magic System.md",
  "Lore/magic system.md",
  "Lore.md",
  "attachments/map.png",
];
const selected = paths.map((path) =>
  candidate(
    path,
    path === "Lore.md"
      ? ["World Bible"]
      : path === "Characters/Lin Feng.md"
        ? ["Little Crane"]
        : [],
    path === "Lore.md" ? "kb/vault/Lore/Lore.md" : undefined,
  ),
);
function convert(
  text: string,
  source = selected[0],
  pool = selected,
  existing: ImportLinkCandidate[] = [],
) {
  return convertNote(text, {
    source,
    index: createLinkIndex(pool, existing),
    attachmentFolder: "attachments",
    aheadFolder: "kb/vault/",
  });
}
const codec = mdxCodec({ schema: buildDocumentSchema() });
function links(note: ConvertedNote, uris: ReadonlyMap<string, string> = new Map()) {
  const hrefs = respell(note, uris);
  return walkLinkOccurrences(codec.parse(note.template).blocks).map((link, index) => ({
    label: link.label,
    kind: link.kind,
    href: hrefs.get(index) ?? link.attrs.href,
  }));
}

describe("note conversion", () => {
  it("keeps frontmatter verbatim, binds all Chapter 1 occurrences including its image", () => {
    const text = readFileSync(join(root, paths[0]), "utf8");
    const converted = convert(text);
    expect(splitFrontmatter(converted.template).frontmatter?.text).toBe(
      splitFrontmatter(text).frontmatter?.text,
    );
    expect(splitFrontmatter(converted.template).body.trimStart()).toMatch(/^# Chapter 1: The Gate/);
    expect(links(converted).map((link) => [link.label, link.href])).toEqual([
      ["the protagonist", "kb/vault/Characters/Lin Feng.md"],
      ["Cultivation Realms > Foundation", "kb/vault/Lore/Cultivation Realms.md#Foundation"],
      ["Sects", "kb/vault/Lore/Sects.md"],
      ["map.png", "kb/vault/attachments/map.png"],
      ["Cultivation Realms", "kb/vault/Lore/Cultivation Realms.md"],
    ]);
    expect(links(converted).filter((link) => link.kind === "image")).toHaveLength(1);
    expect(converted.targets.size).toBe(5);
    expect(converted.template).toContain("%%");
    expect(converted.template).toContain("==");
  });
  it("converts relative Markdown destinations without losing labels, title or external links", () => {
    const result = convert(readFileSync(join(root, "Chapters/Ch 2.md"), "utf8"), selected[1]);
    expect(links(result).map((link) => [link.label, link.href])).toEqual([
      ["Chapter 1 - The Gate", "kb/vault/Chapters/Chapter 1 - The Gate.md"],
      ["the sect register", "kb/vault/Lore/Sects.md"],
      ["a clan ledger", "kb/vault/Chapters/Sects and Clans.md"],
      ["Chapter 1 - The Gate", "kb/vault/Chapters/Chapter 1 - The Gate.md"],
      ["Lin", "kb/vault/Characters/Lin Feng.md"],
    ]);
    expect(result.template).toContain("\n\n[Chapter 1 - The Gate]");
    const titled = convert(
      '[**Lin**](<../Characters/Lin Feng.md> "title") [web](https://example.com)',
      selected[1],
    );
    expect(titled.template).toMatch(
      /^\[\*\*Lin\*\*\]\(mfimport-0-z "title"\) \[web\]\(https:\/\/example.com\)$/,
    );
    expect(links(titled).map((link) => link.href)).toEqual([
      "kb/vault/Characters/Lin Feng.md",
      "https://example.com",
    ]);
  });
  it("handles destinations with balanced parentheses, encoded names and titles", () => {
    const pool = [candidate("Chapters/Chapter (2).md"), selected[0]];
    const result = convert('[next](Chapter%20(2).md "kept")', selected[0], pool);
    expect(links(result).map((link) => link.href)).toEqual(["kb/vault/Chapters/Chapter (2).md"]);
    expect(result.template).toContain('"kept"');
  });
  it("leaves code and comments untouched; converts table links without destroying the table", () => {
    const text =
      "`[[Sects]]`\n\n```\n[[Sects]]\n```\n\n%% [[Sects]] %%\n\n<!-- [[Sects]] -->\n\n| Who |\n| --- |\n| [[Lin Feng\\|Lin]] |\n";
    const result = convert(text);
    expect(result.template).toContain("`[[Sects]]`");
    expect(result.template).toContain("%% [[Sects]] %%");
    expect(result.template).toContain("<!-- [[Sects]] -->");
    expect(links(result).map((link) => link.label)).toEqual(["Lin"]);
    expect(codec.parse(result.template).blocks.at(-1)?.type.name).toBe("table");
  });
  it("keeps unreadable YAML verbatim in the body", () => {
    const result = convert("---\naliases: [unterminated\n---\nBody");
    expect(result.template).toBe("---\naliases: [unterminated\n---\nBody");
  });
  it("honors exact case, source folder, path depth, aliases, attachment folder and prose suffixes", () => {
    const result = convert(
      "[[Magic System]] [[magic system]] [[World Bible]] [[Little Crane|Crane]] [[Chapter 3 - Ash.txt]] ![[map.png|300]] [[Chapter 9]]",
    );
    expect([...result.targets.values()]).toContain("Chapters/Chapter 3 - Ash.txt");
    expect(
      links(result)
        .slice(0, 2)
        .map((link) => link.href),
    ).toEqual(["kb/vault/Lore/Magic System.md", "kb/vault/Lore/magic system.md"]);
    expect(links(result).at(-1)?.href).toBe("kb/vault/Chapter 9.md");
    const pool = [
      candidate("A/Budget.md"),
      candidate("B/Budget.md"),
      candidate("A/Holder.md"),
      candidate("attachments/map.png"),
      candidate("other/map.png"),
    ];
    const index = createLinkIndex(pool, []);
    expect(index.resolveLinkpath("Budget", pool[2])?.id).toBe("A/Budget.md");
    expect(index.resolveLinkpath("map.png", pool[2], "attachments", true)?.id).toBe(
      "attachments/map.png",
    );
  });
  it("selection wins; project fallback shares paste's path-qualified ranking and honors existing aliases", () => {
    const source = { ...candidate("Ch.md"), rootId: null, uri: "manuscript/Ch.md" };
    const existing = [
      candidate("Lore/Sects.md", [], "kb/Lore/Sects.md"),
      candidate("Archive/Lore/Sects.md", [], "manuscript/Archive/Lore/Sects.md"),
      candidate("World.md", ["World Bible"], "kb/Lore/World.md"),
    ];
    const result = convert("[[Lore/Sects]] [[World Bible]]", source, [source], existing);
    expect(links(result).map((link) => link.href)).toEqual([
      "kb/Lore/Sects.md",
      "kb/Lore/World.md",
    ]);
    const own = candidate("Sects.md");
    own.rootId = null;
    expect(convert("[[Sects]]", source, [source, own], existing).targets.get(0)).toBe(own.id);
  });
  it("edits only destinations: a picture inside a link and a code-span label stay intact", () => {
    const image = convert("[![cover](../attachments/map.png)](../Lore/Sects.md) after");
    expect(image.template.replace(/mfimport-\d+-z/g, "@")).toBe("[![cover](@)](@) after");
    expect(links(image).map((link) => [link.kind, link.href])).toEqual([
      ["image", "kb/vault/attachments/map.png"],
    ]);
    expect([...image.targets]).toEqual([[0, "attachments/map.png"]]);
    expect(
      convert("[`x](x`](../Lore/Sects.md) after").template.replace(/mfimport-\d+-z/g, "@"),
    ).toBe("[`x](x`](@) after");
  });
  it("carries identity per occurrence, never through a shared or hand-written address", () => {
    const source = candidate("Holder.md");
    const a = { ...candidate("A/map.png"), uri: "kb/vault/B/map.png" };
    const b = candidate("B/map.png");
    const shared = convert("![[A/map.png]] ![[B/map.png]]", source, [source, a, b]);
    expect([...shared.targets]).toEqual([
      [0, "A/map.png"],
      [1, "B/map.png"],
    ]);
    const manual = convert("[manual](/kb/vault/Lore/Sects) [[Sects]]");
    expect([...manual.targets]).toEqual([[1, "Lore/Sects.md"]]);
  });
  it("ranks a path-segment match over a longer name that merely ends with it", () => {
    const source = { ...candidate("Ch.md"), rootId: null, uri: "manuscript/Ch.md" };
    const existing = [
      candidate("Sects.md", [], "kb/Sects.md"),
      candidate("FootSects.md", [], "kb/FootSects.md"),
    ];
    const result = convert("[[Sects]]", source, [source], existing);
    expect(result.targets.get(0)).toBe("Sects.md");
  });
});
