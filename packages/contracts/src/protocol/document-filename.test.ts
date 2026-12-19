import { describe, expect, it } from "vitest";
import { addressLeaves, shownTitle } from "./document-filename.js";
import { classifyFiletype, filetypeForKnownMimeType } from "./filetype.js";

describe("names as written", () => {
  it("lets a typed address reach its chapter, and a program's only its exact name", () => {
    expect(addressLeaves("Chapter 3")).toEqual(["Chapter 3", "Chapter 3.md"]);
    expect(addressLeaves("Kael~b21c")).toEqual(["Kael~b21c", "Kael.md~b21c"]);
    expect(addressLeaves("Ch.1")).toEqual(["Ch.1", "Ch.1.md"]);
    for (const leaf of ["report.md", "outline.json", "cover.png", "book.epub"])
      expect(addressLeaves(leaf)).toEqual([leaf]);
    expect(addressLeaves("report", true)).toEqual(["report"]);
  });

  it("hides .md on a chapter only", () => {
    expect(shownTitle("Chapter 1.md", true)).toBe("Chapter 1");
    expect(shownTitle("Chapter 1.md", "unknown")).toBe("Chapter 1");
    expect(shownTitle("notes.md", false)).toBe("notes.md");
    expect(shownTitle(".md", true)).toBe(".md");
    expect(shownTitle("notes.txt", true)).toBe("notes.txt");
  });

  it("never reads a prototype key as a registered type", () => {
    for (const unregistered of ["constructor", "__proto__", "toString"]) {
      expect(classifyFiletype(unregistered)).toEqual({ kind: "unknown" });
      expect(filetypeForKnownMimeType(unregistered)).toBeNull();
    }
  });
});
