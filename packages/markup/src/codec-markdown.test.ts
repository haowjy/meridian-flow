import { describe, expect, it } from "vitest";
import {
  blocksOf,
  docFrom,
  emptyParagraph,
  expectStable,
  m,
  paragraph,
  parsedDoc,
  schema,
  t,
} from "./codec-test-support.js";
import { markdownCodec, mdxCodec, UNSCOPED_DOCUMENT_LINKS } from "./index.js";
import { walkLinkOccurrences } from "./link-occurrences.js";

it.each([markdownCodec({ schema }), mdxCodec({ schema })])(
  "preserves a link around code and a bold run spanning code",
  (codec) => {
    const input =
      "[`file[1].md`](https://example.com/chapter) **Full `classDef` with fill**\n\n[` `](https://example.com/space)";
    const blocks = [
      paragraph(
        t("file[1].md", [m("code"), m("link", { href: "https://example.com/chapter" })]),
        t(" "),
        t("Full ", [m("strong")]),
        t("classDef", [m("strong"), m("code")]),
        t(" with fill", [m("strong")]),
      ),
      paragraph(t(" ", [m("code"), m("link", { href: "https://example.com/space" })])),
    ];
    expect(codec.serialize(codec.parse(input).blocks, UNSCOPED_DOCUMENT_LINKS)).toBe(`${input}\n`);
    expect(docFrom(codec.parse(input).blocks).toJSON()).toEqual(docFrom(blocks).toJSON());
  },
);

describe.each([
  ["Markdown", markdownCodec({ schema })],
  ["MDX", mdxCodec({ schema })],
])("%s adjacent code spans", (_name, codec) => {
  it.each([
    "`a`**`b`**",
    "`a`[`b`](https://example.com/x)",
    "**`a`**`b`",
    "[`a`](https://example.com/x)`b`",
  ])("keeps both spans and their marks: %s", (input) => {
    const parsed = codec.parse(input).blocks;
    expect(parsed[0]?.textContent).toBe("ab");
    const wire = codec.serialize(parsed, UNSCOPED_DOCUMENT_LINKS);
    expect(wire).toBe(`${input}\n`);
    expect(docFrom(codec.parse(wire).blocks).toJSON()).toEqual(docFrom(parsed).toJSON());
  });
});

describe("markdown codec round-trip corpus", () => {
  const codec = markdownCodec({ schema });

  // Tab is a key a writer presses in prose (the editor inserts one), so the
  // wire has to carry it. A tab in the middle of a line is literal; a LEADING
  // tab would parse back as an indented code block, so it goes out as a
  // character reference and comes back a tab.
  it("carries a tab through prose, wherever in the line it falls", () => {
    const withTabs = [
      paragraph(t("mid\tsentence tab")),
      paragraph(t("\tleading tab")),
      schema.node("paragraph", { level: 2 }, [t("\tindented heading")]),
    ];
    const wire = codec.serialize(withTabs, UNSCOPED_DOCUMENT_LINKS);

    expect(wire).toBe("mid\tsentence tab\n\n&#x9;leading tab\n\n## &#x9;indented heading\n");
    expect(docFrom(codec.parse(wire).blocks).toJSON()).toEqual(docFrom(withTabs).toJSON());
    expectStable(codec, wire);
  });

  it("carries a line ending that starts marked text", () => {
    for (const mark of ["em", "strong", "strike"] as const) {
      const doc = [paragraph(t("\na", [m(mark)]))];
      const wire = codec.serialize(doc, UNSCOPED_DOCUMENT_LINKS);
      expect(codec.parse(wire).blocks[0]?.toJSON()).toEqual(doc[0]?.toJSON());
      expectStable(codec, wire);
    }
  });

  it.each(["a(b.md", "folder\\ notes.md", "a\\<b> c.md"])(
    "carries destination %j through the wire unchanged",
    (href) => {
      const doc = [paragraph(schema.node("reference", { href, title: null, label: "x" }))];
      const wire = codec.serialize(doc, UNSCOPED_DOCUMENT_LINKS);
      expect(codec.parse(wire).blocks[0]?.toJSON()).toEqual(doc[0]?.toJSON());
      expectStable(codec, wire);
    },
  );

  it("never lets a destination span lines", () => {
    const doc = [
      paragraph(schema.node("reference", { href: "a\nb\r\nc.md", title: null, label: "x" })),
    ];
    const wire = codec.serialize(doc, UNSCOPED_DOCUMENT_LINKS);
    expect(wire).toBe("[x](a%0Ab%0D%0Ac.md)\n");
    expect(codec.parse(wire).blocks[0]?.firstChild?.type.name).toBe("reference");
    expect(codec.parse(wire).blocks[0]?.firstChild?.attrs.href).toBe("a%0Ab%0D%0Ac.md");
  });

  it("parses mixed task list item checked attrs", () => {
    const doc = parsedDoc(codec, "- [x] a\n- plain\n- [ ] b\n");
    expect(blocksOf(doc).map((block) => [block.attrs.path, block.attrs.marker])).toEqual([
      ["-", "done"],
      ["-", "item"],
      ["-", "todo"],
    ]);
  });

  it("stabilizes empty paragraphs through the NBSP wire sentinel", () => {
    const doc = docFrom([paragraph(t("a")), emptyParagraph(), emptyParagraph(), paragraph(t("b"))]);
    const serialized = codec.serialize(blocksOf(doc), UNSCOPED_DOCUMENT_LINKS);
    expect(serialized.split("\n").filter((line) => line === "\u00a0")).toHaveLength(2);
    expect(parsedDoc(codec, serialized).toJSON()).toEqual(doc.toJSON());
  });

  it("maps blank ingress to one empty paragraph", () => {
    expect(codec.parse(" \n\t").blocks).toHaveLength(1);
    expect(codec.parse(" \n\t").blocks[0]?.type.name).toBe("paragraph");
    expect(codec.parse(" \n\t").blocks[0]?.childCount).toBe(0);
  });

  it("serializes all-empty documents to an empty string", () => {
    expect(codec.serialize([emptyParagraph()], UNSCOPED_DOCUMENT_LINKS)).toBe("");
    expect(codec.serialize([emptyParagraph(), emptyParagraph()], UNSCOPED_DOCUMENT_LINKS)).toBe("");
    expect(codec.serializeBlocks([emptyParagraph()], UNSCOPED_DOCUMENT_LINKS)).toEqual([
      { body: "", gap: "", open: "" },
    ]);
  });

  it("keeps [[name]] literal text, never a link", () => {
    const input = "Before [[Chapter 213]], [[characters/Kael]], [[A|B]], and ![[Realm Map]].";
    const parsed = codec.parse(input).blocks;
    expect(parsed[0]?.textContent).toBe(input);
    expect(parsed[0]?.rangeHasMark(0, parsed[0].content.size, schema.marks.link)).toBe(false);
    expect(
      codec.parse(codec.serialize(parsed, UNSCOPED_DOCUMENT_LINKS)).blocks[0]?.textContent,
    ).toBe(input);
    expectStable(codec, codec.serialize(parsed, UNSCOPED_DOCUMENT_LINKS));
  });

  it("keeps HTAB-containing and enclosed destinations parseable", () => {
    for (const block of [
      paragraph(t("label", [m("link", { href: "A\tB.md", title: null })])),
      paragraph(schema.node("image", { src: "A\tB.png", alt: "alt", title: null })),
      paragraph(t("label", [m("link", { href: "A\tB.md", title: "t" })])),
      paragraph(schema.node("image", { src: "A\tB.png", alt: "alt", title: "t" })),
    ]) {
      const serialized = codec.serialize([block], UNSCOPED_DOCUMENT_LINKS);
      const reparsed = codec.parse(serialized).blocks;
      expect(docFrom(reparsed).toJSON()).toEqual(docFrom([block]).toJSON());
      expect(codec.serialize(reparsed, UNSCOPED_DOCUMENT_LINKS)).toBe(serialized);
    }

    for (const input of [
      '[x](<A\tB.md>\n"title")',
      '![x](<A\tB.png>\n"title")',
      "[x](<A\tB.md>\n(title))",
      "[a\\](<b](<A\tB.md>)",
      "![a [b](<inner>)](<A\tB.png>)",
    ]) {
      expectStable(codec, input);
    }
  });

  it("does not rewrite link-looking text in code or raw HTML", () => {
    for (const input of ["`[label](<A B.md>)`", "```md\n[label](<A B.md>)\n```"]) {
      expect(codec.serialize(codec.parse(input).blocks, UNSCOPED_DOCUMENT_LINKS)).toBe(
        `${input}\n`,
      );
    }

    const indented = "    [label](<A B.md>)";
    const indentedParsed = codec.parse(indented).blocks;
    expect(
      docFrom(indentedParsed).rangeHasMark(
        0,
        docFrom(indentedParsed).content.size,
        schema.marks.link,
      ),
    ).toBe(false);
    expect(indentedParsed[0]?.textContent).toContain("[label](<A B.md>)");
    expectStable(codec, indented);

    for (const input of [
      '<span title="[label](A.md)">x</span>',
      "<!-- [label](A.md) -->",
      "%% [label](A.md) %%",
      "%% [[Note]] %%",
      "<script>[label](A.md)</script>",
      "<div>\n[label](A.md)\n</div>",
    ]) {
      const htmlParsed = codec.parse(input).blocks;
      expect(
        docFrom(htmlParsed).rangeHasMark(0, docFrom(htmlParsed).content.size, schema.marks.link),
      ).toBe(false);
      expect(walkLinkOccurrences(htmlParsed)).toEqual([]);
      expect(htmlParsed.map((block) => block.textContent).join("\n")).toMatch(
        /\[label\]\(A\.md\)|\[\[Note\]\]/,
      );
      expectStable(codec, input);
    }

    const htmlCommentBlock = codec.parse("<!-- [label](A.md) -->").blocks;
    expect(htmlCommentBlock[0]?.type.name).toBe("comment_block");
    expect(htmlCommentBlock[0]?.attrs.syntax).toBe("html");
    const obsCommentBlock = codec.parse("%% [[Note]] %%").blocks;
    expect(obsCommentBlock[0]?.type.name).toBe("comment_block");
    expect(obsCommentBlock[0]?.attrs.syntax).toBe("obsidian");
    const inlineComments = codec.parse(
      "Before <!-- [label](A.md) --> mid %% [[Note]] %% after",
    ).blocks;
    expect(walkLinkOccurrences(inlineComments)).toEqual([]);
    expect(inlineComments[0]?.child(1).marks[0]?.type.name).toBe("inline_comment");
    expect(inlineComments[0]?.child(1).marks[0]?.attrs).toEqual({ syntax: "html" });
    expect(inlineComments[0]?.child(1).text).toBe("[label](A.md)");
    expect(inlineComments[0]?.child(3).marks[0]?.type.name).toBe("inline_comment");
    expect(inlineComments[0]?.child(3).marks[0]?.attrs).toEqual({ syntax: "obsidian" });
    expect(inlineComments[0]?.child(3).text).toBe("[[Note]]");
    expectStable(codec, "Before <!-- [label](A.md) --> mid %% [[Note]] %% after");

    // Line-leading inline comments, adjacent comments, literal %%, and comments containing -->.
    expectStable(codec, "<!-- TK --> She walked down the wharf.");
    expectStable(codec, "<!-- a --> <!-- b -->");
    const literalPercent = codec.serialize(
      [schema.node("paragraph", null, [schema.text("a %% b %% c")])],
      UNSCOPED_DOCUMENT_LINKS,
    );
    expect(codec.parse(literalPercent).blocks[0]?.textContent).toBe("a %% b %% c");
    const withClosingDelim = codec.serialize(
      [
        schema.node("paragraph", null, [
          schema.text("Before "),
          schema.text("a --> b", [schema.marks.inline_comment.create({ syntax: "html" })]),
          schema.text(" after"),
        ]),
      ],
      UNSCOPED_DOCUMENT_LINKS,
    );
    expect(codec.parse(withClosingDelim).blocks[0]?.child(1).text).toBe("a --> b");
  });

  it("recognizes a link after a container implicitly closes its fence", () => {
    for (const input of [
      "> ```md\n> code\n\n[label](<A B.md>)",
      "- ```md\n  code\n\n[label](<A B.md>)",
    ]) {
      const fenceParsed = codec.parse(input).blocks;
      expect(fenceParsed.at(-1)?.firstChild?.type.name).toBe("reference");
      expect(fenceParsed.at(-1)?.firstChild?.attrs.href).toBe("A B.md");
    }
  });

  it("carries empty auto-paired brackets through the wire unchanged", () => {
    const prose = 'Brackets [] and [[]], parens (), and "quotes".';
    const wire = codec.serialize([paragraph(t(prose))], UNSCOPED_DOCUMENT_LINKS);

    expect(wire).toBe('Brackets \\[] and \\[\\[]], parens (), and "quotes".\n');
    expect(codec.parse(wire).blocks[0]?.textContent).toBe(prose);
    expect(codec.parse(wire).blocks[0]?.child(0).marks).toEqual([]);
    expectStable(codec, wire);
  });
});

describe("explicit links and bare URL round trips", () => {
  const codecs = [
    {
      name: "markdown",
      codec: markdownCodec({ schema: schema }),
    },
    {
      name: "mdx",
      codec: mdxCodec({ schema: schema }),
    },
  ];
  const addressLink = paragraph(
    schema.node("reference", { href: "/kb/a.md", title: null, label: "kb/a.md" }),
  );

  it.each([
    {
      rule: "angle autolink",
      input: "<https://example.com/a.md>",
      expected: paragraph(
        t("https://example.com/a.md", [
          m("link", { href: "https://example.com/a.md", title: null }),
        ]),
      ),
      mdxExpected: paragraph(t("<https://example.com/a.md>")),
    },
    {
      rule: "centered address link",
      input: null,
      initial: schema.node("paragraph", { align: "center" }, addressLink.content),
      expected: addressLink,
      mdxExpected: schema.node("paragraph", { align: "center" }, addressLink.content),
    },
    {
      rule: "matching address with underscores",
      input: null,
      expected: paragraph(t("https://x/_a_", [m("link", { href: "https://x/_a_", title: null })])),
    },
    {
      rule: "bare URL in prose",
      input: "Visit https://x, www.example.com and a@b.c today.",
      expected: paragraph(t("Visit https://x, www.example.com and a@b.c today.")),
    },
  ])("$rule", ({ input, initial, expected, mdxExpected }) => {
    for (const { name, codec } of codecs) {
      const target = name === "mdx" ? (mdxExpected ?? expected) : expected;
      const parsed = codec.parse(
        input ?? codec.serialize([initial ?? expected], UNSCOPED_DOCUMENT_LINKS),
      ).blocks;
      expect(parsed.map((block) => block.toJSON())).toEqual([target.toJSON()]);
      const wire = codec.serialize(parsed, UNSCOPED_DOCUMENT_LINKS);
      expect(codec.parse(wire).blocks.map((block) => block.toJSON())).toEqual([target.toJSON()]);
    }
  });
});

describe.each([
  ["Markdown", markdownCodec({ schema })],
  ["MDX", mdxCodec({ schema })],
])("%s front matter", (_name, codec) => {
  it("keeps raw YAML separate from prose, links and thematic breaks", () => {
    const yaml = [
      'title: "A dash - a colon: and <angle> {braces}"',
      "tags: [pacing]",
      'path: "C:\\notes"',
      "notes: |",
      "  [literal](not-a-link)  ",
      "",
    ].join("\n");
    const input = `---\n${yaml}\n---\n\n[Chapter](chapter.md)\n\n---\n`;
    const { blocks, spans } = codec.parseWithSpans(input);
    expect(blocks.map((block) => block.type.name)).toEqual([
      "frontmatter",
      "paragraph",
      "horizontal_rule",
    ]);
    expect(blocks[0].textContent).toBe(yaml);
    expect(spans.map(({ start, end }) => input.slice(start, end))).toEqual([
      "[Chapter](chapter.md)",
    ]);
    expect(codec.serialize(blocks, UNSCOPED_DOCUMENT_LINKS)).toBe(input);
    expect(codec.parseWithSourceMap(input).sourceMap.every(({ at }) => at.block === 1)).toBe(true);
  });

  it("keeps an empty fence and standalone block addressable without inventing YAML", () => {
    const { blocks } = codec.parse("---\n---");
    expect(blocks.map((block) => block.type.name)).toEqual(["frontmatter"]);
    expect(blocks[0].textContent).toBe("");
    expect(codec.serialize([...blocks, emptyParagraph()], UNSCOPED_DOCUMENT_LINKS)).toBe(
      "---\n---\n\n",
    );
    expect(codec.serializeBlock(blocks[0], UNSCOPED_DOCUMENT_LINKS)).toBe("---\n---");
  });

  it("does not turn separated thematic breaks into front matter on export", () => {
    const input = "***\n\nBody\n\n---\n";
    const { blocks } = codec.parse(input);
    expect(blocks.map((block) => block.type.name)).toEqual([
      "horizontal_rule",
      "paragraph",
      "horizontal_rule",
    ]);
    expectStable(codec, input);
  });
});
