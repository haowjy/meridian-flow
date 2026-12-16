import { expect, it } from "vitest";
import { inspectTree, normalizeTree } from "../mars.js";
import { buildImportFiles } from "./import-files.js";

type Fixture = Record<string, string | Uint8Array>;

const encoder = new TextEncoder();
const skill = (name: string) => `---\nname: ${name}\ndescription: A skill\n---\n\nBody\n`;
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

it("keeps an untranslated Cursor rule and README as text when Mars finds no items", () => {
  const original = { ".cursor/rules/example.mdc": "A rule\r\n", "README.md": "\uFEFFRead me\r\n" };
  expectReviewAndWrite(
    { ...original, "import.toml": "upstream's record" },
    { ...original, "README.md": "Read me\n", "mars.toml": manifest },
  );
});

it("drops non-item repository files in Mars and foreign-plugin packages, keeping root licences", () => {
  expectReviewAndWrite(
    {
      "mars.toml": manifest,
      "skills/real/SKILL.md": skill("real"),
      LICENSE: "Apache-2.0\n",
      "COPYING.txt": "Copy\n",
      NOTICE: "Notice\n",
      "docs/LICENSE.md": "nested license",
      "README.md": "\uFEFFRead me\r\n",
      "plugin/claude/skills/foo/SKILL.md": skill("foo"),
      "docs/guide.md": "Docs",
    },
    {
      "mars.toml": manifest,
      "skills/real/SKILL.md": skill("real"),
      LICENSE: "Apache-2.0\n",
      "COPYING.txt": "Copy\n",
      NOTICE: "Notice\n",
    },
  );
  expectReviewAndWrite(
    {
      ".claude-plugin/plugin.json": '{"name":"fixtures"}',
      "agents/helper.md": "---\nname: helper\ndescription: Helper\n---\n\nBody\n",
      "skills/lint/SKILL.md": skill("lint"),
      "skills/lint/scripts/run.py": "print(1)\n",
      "commands/check.md": "---\ndescription: Check\n---\nRun\n",
      "README.md": "drop",
      "package.json": "{}",
    },
    {
      "mars.toml": manifest,
      "agents/helper.md": "---\nname: helper\ndescription: Helper\n---\n\nBody\n",
      "skills/lint/SKILL.md": skill("lint"),
      "skills/lint/scripts/run.py": "print(1)\n",
    },
  );
  expectReviewAndWrite(
    {
      ".cursor/rules/style.mdc": "Rule text\n",
      "skills/review/SKILL.md": skill("review"),
      "skills/review/checklist.md": "Check 1\n",
      "README.md": "drop",
    },
    {
      "mars.toml": manifest,
      "skills/review/SKILL.md": skill("review"),
      "skills/review/checklist.md": "Check 1\n",
    },
  );
});

it("keeps a selected skill's whole folder and drops unchecked skills and non-item files", () => {
  expectReviewAndWrite(
    {
      "skills/keep/SKILL.md": skill("keep"),
      "skills/keep/resource.txt": "keep",
      "skills/keep/scripts/tool.py": "print('ok')\n",
      "skills/skip/SKILL.md": skill("skip"),
      "skills/skip/notes/extra.txt": "skip",
      "README.md": "drop",
      "CHANGELOG.md": "drop",
    },
    {
      "mars.toml": manifest,
      "skills/keep/SKILL.md": skill("keep"),
      "skills/keep/resource.txt": "keep",
      "skills/keep/scripts/tool.py": "print('ok')\n",
    },
    ["skills/keep/SKILL.md"],
  );
});

it("replaces a translated skill path, moves its support files, and drops non-item files", () => {
  const review = expectReviewAndWrite(
    {
      "example/SKILL.md":
        "---\nname: example\ndescription: A skill\nallowed-tools: Read\n---\n\nBody\n",
      "example/reference/guide.txt": "from the skill",
      "example/data.bin": Uint8Array.of(0, 0x41),
      "docs/banner.png": Uint8Array.of(0, 0x89),
      "skills/example/reference/guide.txt": "unowned file at destination",
      "import.toml": "upstream's record",
    },
    {
      "mars.toml": manifest,
      "skills/example/SKILL.md":
        "---\nname: example\ndescription: A skill\nharness-overrides:\n  claude:\n    allowed-tools: Read\n---\n\nBody\n",
      "skills/example/reference/guide.txt": "from the skill",
    },
  );
  expect(review.dropped).toEqual([
    { path: "docs/banner.png", reason: "unowned" },
    { path: "example/data.bin", reason: "non-text" },
    { path: "skills/example/reference/guide.txt", reason: "unowned" },
  ]);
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
    "README.md": "drop",
    "skills/other/SKILL.md": skill("other"),
    "skills/other/payload.txt": "still unselected",
  };
  const expected = { "mars.toml": manifest };
  expect(
    expectReviewAndWrite(original, expected, ["skills/gone/SKILL.md"]).missingSelections,
  ).toEqual(["skills/gone/SKILL.md"]);
  expectReviewAndWrite(original, expected, []);
});
