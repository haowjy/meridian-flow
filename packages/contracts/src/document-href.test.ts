import { expect, it } from "vitest";
import {
  matchDocumentPath,
  resolveDocumentHref,
  spellDocumentHref,
  typedDocumentPath,
} from "./document-href.js";

it.each([
  ["manuscript/v/scenes/base.md", "manuscript/other/next.md", "../../other/next.md"],
  ["manuscript/x/base.md", "manuscript/x", "../x"],
  [
    ".meridian/works/w1/scratch/notes/base.md",
    ".meridian/works/w1/scratch/Gate.md",
    "/.meridian/works/w1/scratch/Gate.md",
  ],
  [
    ".meridian/works/w1/scratch/base.md",
    ".meridian/works/w2/scratch/Gate.md",
    "/.meridian/works/w2/scratch/Gate.md",
  ],
  [
    ".meridian/chats/c12/scratch/notes/base.md",
    ".meridian/chats/c12/scratch/Gate.md",
    "/.meridian/chats/c12/scratch/Gate.md",
  ],
  [
    ".meridian/chats/c12/scratch/one.md",
    ".meridian/chats/c40/scratch/two.md",
    "/.meridian/chats/c40/scratch/two.md",
  ],
  [
    "manuscript/other/base.md",
    "manuscript/volume 1/100% ready#final?.md",
    "../volume 1/100%25 ready%23final%3F.md",
  ],
])("round-trips %s → %s as %s", (holder, target, href) => {
  expect(spellDocumentHref(holder, { kind: "document", uri: target })).toBe(href);
  expect(resolveDocumentHref(href, holder)).toEqual({ kind: "document", uri: target, suffix: "" });
});

it.each([
  ["Kb://cast/Lin%20Feng.md#bio", "kb/cast/Lin Feng.md", "#bio"],
  [
    "chapter%23draft%3F.md?view=outline#scene",
    "manuscript/v/chapter#draft?.md",
    "?view=outline#scene",
  ],
  ["foo/bar://x.md", "manuscript/v/foo/bar:/x.md", ""],
])("resolves %s without mistaking authority or encoded path for syntax", (href, uri, suffix) => {
  expect(resolveDocumentHref(href, "manuscript/v/base.md")).toEqual({
    kind: "document",
    uri,
    suffix,
  });
});

it.each([
  ["", "manuscript/base.md"],
  ["//chapter.md", "manuscript/base.md"],
  ["https://example.com/chapter.md", "manuscript/base.md"],
  ["chapter.md", null],
  ["../../../chapter.md", "manuscript/v/base.md"],
  ["../c40/plan.md", ".meridian/chats/c12/scratch/one.md"],
  ["bad%escape.md", "manuscript/base.md"],
  ["chapter%2Fscene.md", "manuscript/base.md"],
])("rejects invalid document destination %s", (href, holder) => {
  expect(resolveDocumentHref(href, holder)).toBeNull();
});

it.each(["./", "~/"])("never spells non-document %s", (target) => {
  expect(() => spellDocumentHref(null, { kind: "document", uri: target })).toThrow(RangeError);
});

it.each([
  ["chapter", ["chapter.md"], "chapter.md"],
  ["chapter.md", ["chapter"], null],
  ["chapter", ["chapter", "chapter.md"], "chapter"],
  ["chapter", ["chapter.json", "chapter.md"], "chapter.md"],
  ["outline", ["outline.json"], "outline.json"],
  ["outline", ["outline.json", "outline.yaml"], null],
  ["Vol", ["Vol. 2"], null],
  ["Chapter", ["chapter.md"], null],
])("matches the catalog path %s", (path, candidates, expected) => {
  expect(matchDocumentPath(candidates, path, (candidate) => candidate)).toBe(expected);
});

it("spells a typed path as the chapter it creates, folders untouched", () => {
  expect(typedDocumentPath("book/chapter")).toBe("book/chapter.md");
  expect(typedDocumentPath("book.md/notes.txt")).toBe("book.md/notes.txt");
  expect(resolveDocumentHref("/kb/World/100%25/%23draft/", null)).toEqual({
    kind: "folder",
    uri: "kb/World/100%/#draft",
    suffix: "",
  });
  expect(spellDocumentHref(null, { kind: "folder", uri: "kb/World/100%/#draft" })).toBe(
    "/kb/World/100%25/%23draft/",
  );
  expect(resolveDocumentHref("/manuscript/", null)).toEqual({
    kind: "folder",
    uri: "manuscript",
    suffix: "",
  });
});
