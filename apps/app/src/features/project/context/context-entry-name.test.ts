import { describe, expect, it } from "vitest";

import { entryNameStemEnd, storedDocumentName } from "./context-entry-name";

describe("entryNameStemEnd", () => {
  it("selects all of a name without a known extension, even a dotted one", () => {
    expect(entryNameStemEnd("Makefile")).toBe("Makefile".length);
    expect(entryNameStemEnd("Vol. 2")).toBe("Vol. 2".length);
  });

  it("selects the part before a known extension", () => {
    expect(entryNameStemEnd("Chapter 13.md")).toBe("Chapter 13".length);
    expect(entryNameStemEnd("Vol. 2.json")).toBe("Vol. 2".length);
  });
});

describe("storedDocumentName", () => {
  const chapter = { name: "Chapter 13.md", filetype: "markdown" };
  it("keeps a chapter's `.md` when the writer leaves it off", () => {
    expect(storedDocumentName("Chapter 14", chapter)).toBe("Chapter 14.md");
    expect(storedDocumentName("Chapter 14.md", chapter)).toBe("Chapter 14.md");
  });

  it("stores any other name exactly as typed", () => {
    expect(storedDocumentName("settings", { name: "config.toml", filetype: "source" })).toBe(
      "settings",
    );
    expect(storedDocumentName("draft", { name: "report", filetype: "markdown" })).toBe("draft");
  });
});
