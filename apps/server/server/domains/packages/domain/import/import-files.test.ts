import { expect, it } from "vitest";
import { inspectTree, normalizeTree } from "../mars.js";
import { buildImportFiles } from "./import-files.js";

type Fixture = Record<string, string | Uint8Array>;

const encoder = new TextEncoder();
const skill = (name: string) => `---\nname: ${name}\ndescription: A skill\n---\nBody\n`;
const manifest = '[package]\nschema = 1\nname = "fixtures"\n';

function build(fixture: Fixture, selection?: string[]) {
  const tree = Object.fromEntries(
    Object.entries(fixture).map(([path, content]) => [
      path,
      typeof content === "string" ? encoder.encode(content) : content,
    ]),
  );
  return buildImportFiles({
    tree,
    inspection: inspectTree(tree),
    normalized: normalizeTree(tree, { source: { name: "fixtures" } }).packages[0]?.prepared,
    selection,
  });
}

function expectReviewAndWrite(
  fixture: Fixture,
  expected: Record<string, string>,
  selection?: string[],
) {
  const review = build(fixture, selection);
  expect(review.files).toEqual(expected);
  const written = build(Object.fromEntries(Object.entries(fixture).reverse()), selection);
  expect(Object.entries(written.files)).toEqual(Object.entries(review.files));
  return review;
}

it("keeps an untranslated Cursor rule and the package README as written", () => {
  const original = { ".cursor/rules/example.mdc": "A rule\r\n", "README.md": "\uFEFFRead me\r\n" };
  expectReviewAndWrite(original, { ...original, "mars.toml": manifest });
});

it("drops an unchecked skill's whole subtree, not just its definition", () => {
  expectReviewAndWrite(
    {
      "skills/keep/SKILL.md": skill("keep"),
      "skills/keep/resource.txt": "keep",
      "skills/skip/SKILL.md": skill("skip"),
      "skills/skip/notes/extra.txt": "skip",
      "README.md": "keep too",
    },
    {
      "mars.toml": manifest,
      "skills/keep/SKILL.md": skill("keep"),
      "skills/keep/resource.txt": "keep",
      "README.md": "keep too",
    },
    ["skills/keep/SKILL.md"],
  );
});

it("replaces a translated skill path, moves its text, and numbers displaced files", () => {
  const review = expectReviewAndWrite(
    {
      "example/SKILL.md":
        "---\nname: example\ndescription: A skill\nallowed-tools: Read\n---\nBody\n",
      "example/reference/guide.txt": "from the skill",
      "example/data.bin": Uint8Array.of(0, 0x41),
      "skills/example/reference/guide.txt": "raw text at the destination",
      "skills/example/reference/guide-2.txt": "raw text already numbered",
      "import.toml": "upstream's record",
    },
    {
      "mars.toml": manifest,
      "skills/example/SKILL.md":
        "---\nname: example\ndescription: A skill\nharness-overrides:\n  claude:\n    allowed-tools: Read\n---\nBody\n",
      "skills/example/reference/guide.txt": "from the skill",
      "skills/example/reference/guide-3.txt": "raw text at the destination",
      "skills/example/reference/guide-2.txt": "raw text already numbered",
      "import-2.toml": "upstream's record",
    },
  );
  expect(review.dropped).toEqual([{ path: "example/data.bin", reason: "non-text" }]);
});

it("keeps a newer schema's manifest and raw files without rewriting them", () => {
  const original = {
    "mars.toml": '# A comment\r\n[package]\r\nname = "future"\r\nschema = 42\r\n',
    "skills/example/SKILL.md": skill("example"),
  };
  const withSelection = expectReviewAndWrite(original, original, ["skills/example/SKILL.md"]);
  expect(withSelection.missingSelections).toEqual([]);
});

it("reports a deleted selection without choosing any surviving skills instead", () => {
  const original = {
    "README.md": "still there",
    "skills/other/SKILL.md": skill("other"),
    "skills/other/payload.txt": "still unselected",
  };
  const expected = { "mars.toml": manifest, "README.md": "still there" };
  expect(
    expectReviewAndWrite(original, expected, ["skills/gone/SKILL.md"]).missingSelections,
  ).toEqual(["skills/gone/SKILL.md"]);
  expectReviewAndWrite(original, expected, []);
});
