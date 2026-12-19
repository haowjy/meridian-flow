import { describe, expect, it } from "vitest";
import { parseToolAddress } from "../address.js";
import {
  documentFilenameAt,
  filenameForBinary,
  type NamedRow,
  parseDocumentFilename,
  renderFilename,
  storedFilename,
} from "./document-filename.js";
import {
  classifyFiletype,
  filetypeForKnownMimeType,
  filetypeForKnownPath,
  filetypeForPath,
} from "./filetype.js";
import { sourceAddress } from "./source-address.js";

describe("document filename codec", () => {
  it("normalizes prose, preserves registered suffixes, and round-trips stored parts", () => {
    const cases: string[][] = [
      ["Chapter 13", "Chapter 13", "", "markdown"],
      ...["md", "txt", "markdown", "mdx", "TXT", "md.md"].map((suffix) => [
        `Chapter 13.${suffix}`,
        "Chapter 13",
        "",
        "markdown",
      ]),
      [" config.toml ", "config", "toml", "text"],
      ["app.tsx", "app", "tsx", "typescript"],
      ["Pic.PNG", "Pic", "png", "png"],
      ...["Vol. 2", "Chapter 1.5", "ch12.draft", "foo.constructor", "foo.__proto__"].map((name) => [
        name,
        name,
        "",
        "markdown",
      ]),
    ];
    for (const [input, name, extension, filetype] of cases) {
      const result = parseDocumentFilename(input ?? "");
      expect(result).toEqual({ ok: true, value: { name, extension, filetype } });
      if (result.ok)
        expect(
          parseDocumentFilename(renderFilename(result.value.name, result.value.extension)),
        ).toEqual(result);
    }
    for (const sourceExtension of ["toml", "xml", "json", "", "png"]) {
      const result = parseDocumentFilename("settings", { sourceExtension });
      expect(result.ok && result.value.extension).toBe(sourceExtension);
      if (result.ok)
        expect(
          parseDocumentFilename(renderFilename(result.value.name, result.value.extension)),
        ).toEqual(result);
    }
    expect(parseDocumentFilename("settings.txt", { sourceExtension: "toml" })).toEqual({
      ok: true,
      value: { name: "settings", extension: "", filetype: "markdown" },
    });
    expect(parseDocumentFilename("Pic.PNG")).toEqual({
      ok: true,
      value: { name: "Pic", extension: "png", filetype: "png" },
    });
    expect(parseDocumentFilename("archive.unknown").ok).toBe(true);
    for (const unregistered of ["constructor", "__proto__", "toString"]) {
      expect(classifyFiletype(unregistered)).toEqual({ kind: "unknown" });
      expect(filetypeForKnownMimeType(unregistered)).toBeNull();
    }
  });
  it("round-trips generated dotted names, explicit extensions and inherited destinations", () => {
    for (const stem of [
      "chapter",
      "Chapter 1.5",
      "Vol. 2",
      ".hidden",
      "ch12.draft",
      "part.md.middle",
      "data.json",
    ])
      for (const suffix of [
        "",
        ".md",
        ".TXT",
        ".md.md",
        ".markdown.mdx",
        ".ts",
        ".TSX",
        ".toml",
        ".xml",
        ".JSON",
        ".jpeg",
        ".PNG",
        ".unknown",
      ])
        for (const sourceExtension of [undefined, "", "json", "toml", "png"]) {
          const input = ` ${stem}${suffix} `;
          const result = parseDocumentFilename(input, { sourceExtension });
          if (result.ok)
            expect(
              parseDocumentFilename(renderFilename(result.value.name, result.value.extension)),
            ).toEqual(result);
        }
    for (const path of ["chapter", "chapter.draft", "folder.md/chapter"]) {
      expect(filetypeForPath(path)).toBe("markdown");
      expect(filetypeForKnownPath(path)).toBeNull();
    }
    for (const path of ["chapter.txt", "chapter.mdx", "chapter.MD"])
      expect(filetypeForKnownPath(path)).toBe("markdown");
  });
  it("chooses binary storage suffixes without a second identity parser", () => {
    for (const [input, type, mime, name, extension] of [
      ["x.txt", "pdf", "application/pdf", "x", "pdf"],
      ["image.md.md", "image", "image/png", "image", "png"],
      ["LICENSE", "binary", "application/octet-stream", "LICENSE", ""],
      ["notes.txt", "binary", "text/plain", "notes", ""],
      ["x.PNG", "pdf", "application/pdf", "x", "png"],
    ]) {
      const parsed = parseDocumentFilename(input ?? "");
      expect(parsed.ok).toBe(true);
      if (!parsed.ok) continue;
      const result = filenameForBinary(parsed.value, type ?? "", mime);
      expect(result).toMatchObject({ name, extension });
      expect(parseDocumentFilename(renderFilename(result.name, result.extension))).toEqual({
        ok: true,
        value: result,
      });
    }
  });
  it("refuses empty stems and prose names that impersonate registered non-prose files", () => {
    for (const input of ["", " ", ".", "..", ".md", " .TXT ", "data.json.md", "data.json.txt.md"]) {
      expect(parseDocumentFilename(input)).toMatchObject({
        ok: false,
        error: { code: "invalid_name" },
      });
    }
    const result = parseDocumentFilename("data.json.md");
    if (!result.ok) expect(result.error.message).toContain("drop `.json`");
  });
});

const stored = (raw: string, current?: NamedRow) => {
  const result = storedFilename(raw, current);
  return result.ok ? result.name : `refused: ${result.message}`;
};

it("keeps literal filenames for Markdown and source documents in packages", () => {
  for (const [scheme, path] of [
    ["space", ".mars/agents/coder.md"],
    ["home", ".agents/packages/writers/agents/coder.md"],
    ["space", "AGENTS.md"],
    ["space", "chapters/AGENTS.md"],
    ["space", "chapters/arc2/AGENTS.md~a1b2"],
  ] as const) {
    const result = documentFilenameAt(sourceAddress(scheme, path));
    expect(result).toEqual({
      ok: true,
      value: {
        name: path
          .split("/")
          .at(-1)
          ?.replace(/\.md(?:~[0-9a-f]+)?$/, ""),
        extension: "md",
        filetype: "markdown",
      },
    });
  }
  for (const mounted of [
    "~/spaces/me/AGENTS.md",
    "~/spaces/me/style/AGENTS.md",
    "~/spaces/world/AGENTS.md",
    "~/spaces/world/factions/AGENTS.md~a1b2",
  ]) {
    const address = parseToolAddress(mounted);
    expect(address).not.toBeNull();
    if (!address) continue;
    expect(documentFilenameAt(address)).toEqual({
      ok: true,
      value: { name: "AGENTS", extension: "md", filetype: "markdown" },
    });
  }
  for (const nonSpace of [
    sourceAddress("home", "AGENTS.md"),
    sourceAddress("home", "notes/AGENTS.md"),
    sourceAddress("scratch", "AGENTS.md"),
    sourceAddress("uploads", "AGENTS.md"),
  ]) {
    expect(documentFilenameAt(nonSpace)).toEqual({
      ok: true,
      value: { name: "AGENTS", extension: "", filetype: "markdown" },
    });
  }
  for (const [scheme, path] of [
    ["space", ".mars/packages/writers/mars.toml"],
    ["home", ".mars/skills/demo/notes.txt"],
    ["home", ".meridian/config.toml"],
  ] as const) {
    const result = documentFilenameAt(sourceAddress(scheme, path));
    expect(result.ok && result.value.filetype).toBe("source");
    if (result.ok)
      expect(renderFilename(result.value.name, result.value.extension)).toBe(
        path.split("/").at(-1),
      );
  }
});

describe("storedFilename", () => {
  it("stores a prose document without an extension", () => {
    expect(stored("Chapter 13")).toBe("Chapter 13");
    expect(stored("Chapter 13.md")).toBe("Chapter 13");
    expect(stored("Chapter 13.txt")).toBe("Chapter 13");
    expect(stored("notes.txt")).toBe("notes");
  });

  it("keeps a visible extension, lower-cased", () => {
    expect(stored("outline.json")).toBe("outline.json");
    expect(stored("Map.PNG")).toBe("Map.png");
  });

  it("treats a dotted name as a name", () => {
    expect(stored("Vol. 2")).toBe("Vol. 2");
    expect(stored("Chapter 1.5")).toBe("Chapter 1.5");
  });

  it("keeps the renamed file's extension when none is typed", () => {
    expect(stored("settings", { extension: "toml", editable: true })).toBe("settings.toml");
    expect(stored("pic", { extension: "png", editable: false })).toBe("pic.png");
    expect(stored("Chapter 14", { extension: "", editable: true })).toBe("Chapter 14");
  });

  it("lets a typed extension state the type", () => {
    expect(stored("Chapter 13.md", { extension: "toml", editable: true })).toBe("Chapter 13");
    expect(stored("Notes.txt", { extension: "pdf", editable: false })).toBe("Notes.txt");
    expect(stored("page", { extension: "html", editable: false })).toBe("page.html");
    expect(stored("x.md", { extension: "md", editable: false })).toBe("x.md");
  });

  it("passes the codec's refusal through", () => {
    expect(stored("data.json.md")).toMatch(
      /^refused: .*data\.json\.md.*would show as .*data\.json/,
    );
    expect(stored(".md")).toMatch(/^refused: /);
  });

  it("stores AGENTS.md as Markdown at any depth in a Space or mounted Space only", () => {
    const spaceRoot = sourceAddress("space", "AGENTS.md");
    const spaceNested = sourceAddress("space", "chapters/AGENTS.md");
    const mountPersonal = parseToolAddress("~/spaces/me/style/AGENTS.md") ?? undefined;
    const mountAttached = parseToolAddress("~/spaces/world/AGENTS.md") ?? undefined;
    for (const address of [spaceRoot, spaceNested, mountPersonal, mountAttached]) {
      expect(address).toBeDefined();
      expect(storedFilename("AGENTS.md", undefined, address)).toEqual({
        ok: true,
        name: "AGENTS.md",
        filename: { name: "AGENTS", extension: "md", filetype: "markdown" },
      });
      expect(
        storedFilename(
          "AGENTS.md",
          { extension: "", editable: true, filetype: "markdown" },
          address,
        ),
      ).toEqual({
        ok: true,
        name: "AGENTS.md",
        filename: { name: "AGENTS", extension: "md", filetype: "markdown" },
      });
    }
    expect(
      storedFilename(
        "AGENTS.md",
        { extension: "toml", editable: true, filetype: "text" },
        spaceNested,
      ),
    ).toMatchObject({ ok: true, name: "AGENTS" });
    for (const nonSpace of [
      sourceAddress("home", "AGENTS.md"),
      sourceAddress("scratch", "chapters/AGENTS.md"),
      sourceAddress("uploads", "AGENTS.md"),
    ]) {
      expect(storedFilename("AGENTS.md", undefined, nonSpace)).toEqual({
        ok: true,
        name: "AGENTS",
        filename: { name: "AGENTS", extension: "", filetype: "markdown" },
      });
    }
  });
});
