import { describe, expect, it } from "vitest";
import { deriveIdentityCommitPlan } from "./use-identity-commit";

describe("deriveIdentityCommitPlan", () => {
  const tabNamed = (name: string, filetype: "markdown" | "text" = "markdown") =>
    ({
      kind: "tracked",
      documentId: "doc-1",
      scheme: "space",
      path: `/manuscript/${name}`,
      name,
      editable: true,
      filetype,
      schemaType: "document",
    }) as const;
  const destination = { scheme: "space", folderPath: "/manuscript", workId: undefined } as const;
  const chapter = { name: "Chapter 13.md", filetype: "markdown" };

  it("treats the chapter's name typed with or without `.md` as no change", () => {
    for (const typed of ["Chapter 13", "Chapter 13.md", " Chapter 13 "]) {
      expect(
        deriveIdentityCommitPlan(
          tabNamed("Chapter 13.md"),
          { destination, name: typed },
          null,
          chapter,
        ),
      ).toEqual({ kind: "no-op" });
    }
  });

  it("keeps a chapter's `.md` and stores any other name as typed", () => {
    expect(
      deriveIdentityCommitPlan(
        tabNamed("Chapter 13.md"),
        { destination, name: "Chapter 14" },
        null,
        chapter,
      ),
    ).toMatchObject({ kind: "commit", desired: { name: "Chapter 14.md" } });
    expect(
      deriveIdentityCommitPlan(
        tabNamed("config.toml", "text"),
        { destination, name: "settings" },
        null,
        { name: "config.toml", filetype: "text" },
      ),
    ).toMatchObject({ kind: "commit", desired: { name: "settings" } });
  });
});
