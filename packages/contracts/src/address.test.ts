import {
  classifyDocumentKind,
  classifyTreeEntry,
  formatAddress,
  hiddenEntry,
  type Mount,
  mountMode,
  parseToolAddress,
  resolveHref,
  sameMount,
  spellHref,
  visibleMountedPath,
} from "@meridian/contracts/address";
import { expect, it } from "vitest";

it.each([
  ["../Arc 1/Ch 1.md", false, "document"],
  ["/./manuscript/Arc 1/.context/ash-salt.md", true, "note"],
  ["../Arc 1/.comments/pacing.md", true, "comment"],
  ["/.comments/root.md", true, "comment"],
  ["~/.context~ab12/notes.md~abc1", true, "note"],
  [".context/nested/.comments~ab12/a.md", true, "comment"],
  ["~/Arc 1/.private/draft.md", true, "document"],
  ["/Arc 1/.contextual/notes.md", true, "document"],
])("classifies the document path %s", (path, hidden, kind) => {
  expect(hiddenEntry(path)).toBe(hidden);
  expect(classifyDocumentKind(path)).toBe(kind);
});

it.each([
  ["manuscript/Ch 1.md", "normal"],
  ["manuscript/.context/Mo.md", "note"],
  [".context~ab12/nested/Mo.md", "note"],
  [".mars/skills/.context/Mo.md", "hidden"],
  [".meridian/.context/Mo.md", "hidden"],
  ["manuscript/.context/.private/Mo.md", "hidden"],
  ["manuscript/.comments/a.md", "comment"],
])("gives %s the tree kind %s", (path, kind) => {
  expect(classifyTreeEntry(path)).toBe(kind);
});

it("treats only top-level control folders as inaccessible through a mount", () => {
  expect(visibleMountedPath(".meridian/file.md")).toBe(false);
  expect(visibleMountedPath(".mars~ab12/file.md")).toBe(false);
  expect(visibleMountedPath(".agents/file.md")).toBe(false);
  expect(visibleMountedPath(".context/file.md")).toBe(true);
  expect(visibleMountedPath(".comments/file.md")).toBe(true);
  expect(visibleMountedPath("nested/.meridian/file.md")).toBe(true);
});

it.each([
  [
    "manuscript/Arc 1/Ch 2~1e16",
    { kind: "space" },
    "manuscript/Arc 1/Ch 2~1e16",
    "manuscript/Arc 1/Ch 2~1e16",
  ],
  ["kb/x", { kind: "space" }, "kb/x", "kb/x"],
  ["Prologue:Intro", { kind: "space" }, "Prologue:Intro", "Prologue:Intro"],
  ["/kb/x", { kind: "space" }, "kb/x", "kb/x"],
  [".mars/x", { kind: "space" }, ".mars/x", ".mars/x"],
  [".agents/x", { kind: "space" }, ".mars/x", ".mars/x"],
  ["./.agents/x", { kind: "space" }, ".mars/x", ".mars/x"],
  ["agents:/x", { kind: "space" }, ".mars/x", ".mars/x"],
  [".meridian/unfiled/x", { kind: "space" }, ".meridian/unfiled/x", ".meridian/unfiled/x"],
  [" Arc 1/./Ch 2// ", { kind: "space" }, "Arc 1/Ch 2", "Arc 1/Ch 2"],
  ["/x", { kind: "space" }, "x", "x"],
  ["/", { kind: "space" }, "", ""],
  [".", { kind: "space" }, "", ""],
  ["./", { kind: "space" }, "", ""],
  ["~/spaces/atlas/x", { kind: "mount", alias: "atlas" }, "x", "~/spaces/atlas/x"],
  ["/spaces/atlas/x", { kind: "mount", alias: "atlas" }, "x", "~/spaces/atlas/x"],
  ["/spaces/", { kind: "mount", alias: "" }, "", "~/spaces"],
  ["~/spaces", { kind: "mount", alias: "" }, "", "~/spaces"],
  ["~/notes.md", { kind: "mount", alias: "me" }, "notes.md", "~/spaces/me/notes.md"],
  ["user:/notes.md", { kind: "mount", alias: "me" }, "notes.md", "~/spaces/me/notes.md"],
  ["user:/.mars/x", { kind: "home" }, ".mars/x", "~/.mars/x"],
  ["~", { kind: "home" }, "", "~/"],
  ["~/.mars/x", { kind: "home" }, ".mars/x", "~/.mars/x"],
  ["~/.agents/x", { kind: "home" }, ".mars/x", "~/.mars/x"],
  [".meridian/scratch/x", { kind: "scratch" }, "x", ".meridian/scratch/x"],
  [".meridian/uploads/x", { kind: "uploads" }, "x", ".meridian/uploads/x"],
  [".meridian/scratch/@w3/x", { kind: "scratch" }, "@w3/x", ".meridian/scratch/@w3/x"],
  [".meridian/uploads/@c15/x", { kind: "uploads" }, "@c15/x", ".meridian/uploads/@c15/x"],
  [
    ".meridian/works/w3/scratch/x",
    { kind: "scratch", owner: { kind: "work", workHandle: "w3" } },
    "x",
    ".meridian/works/w3/scratch/x",
  ],
  [
    ".meridian/chats/c12/scratch/x",
    { kind: "scratch", owner: { kind: "chat", chatRef: "c12" } },
    "x",
    ".meridian/chats/c12/scratch/x",
  ],
  [
    ".meridian/chats/c15/uploads/x",
    { kind: "uploads", chatRef: "c15" },
    "x",
    ".meridian/chats/c15/uploads/x",
  ],
  [".meridian/works/", { kind: "space" }, ".meridian/works", ".meridian/works"],
  [
    ".meridian/works/Pacing/scratch/x",
    { kind: "space" },
    ".meridian/works/Pacing/scratch/x",
    ".meridian/works/Pacing/scratch/x",
  ],
  [".meridian/trash/x", { kind: "space" }, ".meridian/trash/x", ".meridian/trash/x"],
  ["Kb:/x", { kind: "space" }, "kb/x", "kb/x"],
  ["UNFILED://", { kind: "space" }, ".meridian/unfiled", ".meridian/unfiled"],
  [
    "scratch:////./@w3//x",
    { kind: "scratch", owner: { kind: "work", workHandle: "w3" } },
    "x",
    ".meridian/works/w3/scratch/x",
  ],
  [
    "scratch://@c12",
    { kind: "scratch", owner: { kind: "chat", chatRef: "c12" } },
    "",
    ".meridian/chats/c12/scratch",
  ],
  ["uploads:/@c15/x", { kind: "uploads", chatRef: "c15" }, "x", ".meridian/chats/c15/uploads/x"],
  [
    "manuscript://@literal/~notes%20",
    { kind: "space" },
    "manuscript/@literal/~notes%20",
    "manuscript/@literal/~notes%20",
  ],
])("parses tool address %s", (raw, mount, path, normalized) => {
  const target = parseToolAddress(raw);
  expect(target).toEqual({ mount, path, normalized });
  if (normalized) expect(parseToolAddress(normalized)).toEqual(target);
  if (target) expect(formatAddress({ mount: target.mount, path: target.path })).toBe(normalized);
});

it.each([
  "",
  "kb/../x",
  "~/../x",
  "scratch://@",
  "scratch://@/x",
  "scratch://@W3/x",
  "scratch://@w03/x",
  "uploads://@w3/x",
  "skills://x",
])("does not parse %s as a tool address", (raw) => {
  expect(parseToolAddress(raw)).toBeNull();
});

it.each([
  ["./Ch%202~1e16/?view=outline#scene", "manuscript/Arc 1/Ch 1", "manuscript/Arc 1/Ch 2~1e16"],
  ["../../kb/x", "manuscript/Arc 1/Ch 1", "kb/x"],
  ["kb/x", "manuscript/Arc 1/Ch 1", "manuscript/Arc 1/kb/x"],
  ["/kb/x", "~/.mars/notes", "~/spaces/me/kb/x"],
  ["kb/x", "~/.mars/notes", "kb/x"],
  ["/kb/x", "scratch://@w3/notes", "kb/x"],
  ["~/x", "uploads://@c15/map.png", "~/spaces/me/x"],
  ["/spaces/atlas/map", "kb/base", "~/spaces/atlas/map"],
  ["/notes.md", "~/spaces/me/a/b.md", "~/spaces/me/notes.md"],
  ["/notes.md", "~/spaces/atlas/a/b.md", "~/spaces/atlas/notes.md"],
  ["/spaces/atlas/map", "~/spaces/me/a/b.md", "~/spaces/atlas/map"],
  ["/../notes.md", "~/spaces/me/a/b.md", null],
  ["/.meridian/uploads/x", null, ".meridian/uploads/x"],
  [".meridian/works/w3/scratch/plan", "manuscript/Arc 1/Ch 2", ".meridian/works/w3/scratch/plan"],
  [".meridian/unfiled/idea", "~/notes", ".meridian/unfiled/idea"],
  ["../x", "scratch://@w3/notes/base", ".meridian/works/w3/scratch/x"],
  ["Kb:/100%25/%23draft%3F", null, "kb/100%/#draft?"],
  ["scratch://x", "scratch://@w3/notes", ".meridian/scratch/x"],
  ["", "kb/x", null],
  ["#heading", "kb/x", null],
  ["x", null, null],
  ["../../x", "kb/base", null],
  ["../x", "~/base", null],
  ["%2e%2e/x", "scratch://@c12/base", null],
  ["../x", "uploads://@c15/base", null],
  ["x%2Fy", "kb/base", null],
  ["x%zz", "kb/base", null],
  ["https://example.com/foo", "kb/base", null],
  ["mailto:writer@example.com", "kb/base", null],
  ["skills://x", "kb/base", null],
  ["//example.com/foo", "kb/base", null],
])("resolves href %s from %s", (href, base, normalized) => {
  expect(resolveHref(href, base === null ? null : parseToolAddress(base))?.normalized ?? null).toBe(
    normalized,
  );
});

it.each([
  ["manuscript/Arc 1/Ch 1", "manuscript/Arc 2/Ch 9", "../Arc 2/Ch 9"],
  ["manuscript/Arc 1/Ch 1", "kb/characters/Kael", "/kb/characters/Kael"],
  ["kb/notes/base", "kb/notes/100% ready#final?", "100%25 ready%23final%3F"],
  ["kb/notes/base", "kb/notes/mailto:x", "./mailto:x"],
  ["kb/notes/base", "kb/notes/~/x", "./~/x"],
  [".meridian/works", ".meridian/unfiled/idea", "unfiled/idea"],
  [".meridian/works/w3/scratch/notes/base", ".meridian/works/w3/scratch/notes/x", "x"],
  [
    ".meridian/works/w3/scratch/notes/base",
    ".meridian/works/w3/scratch/other/x",
    "/.meridian/works/w3/scratch/other/x",
  ],
  [
    ".meridian/works/w3/scratch/notes/base",
    ".meridian/works/w4/scratch/notes/x",
    "/.meridian/works/w4/scratch/notes/x",
  ],
  [
    ".meridian/works/w3/scratch/notes/base",
    ".meridian/chats/c3/scratch/notes/x",
    "/.meridian/chats/c3/scratch/notes/x",
  ],
  [
    ".meridian/chats/c15/uploads/maps/base",
    ".meridian/chats/c16/uploads/maps/x",
    "/.meridian/chats/c16/uploads/maps/x",
  ],
  ["~/notes/base", "~/notes/x", "x"],
  ["~/notes/base", "~/other/x", "~/spaces/me/other/x"],
  ["~/notes/base", "kb/x", "/./kb/x"],
  [null, "spaces/a", "/./spaces/a"],
  [null, "kb/x", "/kb/x"],
])("spells %s → %s as %s", (base, raw, href) => {
  const holder = base === null ? null : parseToolAddress(base);
  const target = parseToolAddress(raw);
  if (!target) throw new Error("Invalid target fixture");
  expect(spellHref(holder, target)).toBe(href);
  expect(resolveHref(href, holder)).toEqual(target);
});

it.each<readonly [Mount, string]>([
  [{ kind: "space" }, "draftable"],
  [{ kind: "home" }, "edit"],
  [{ kind: "scratch" }, "edit"],
  [{ kind: "uploads" }, "read"],
])("uses the mode of %j", (mount, mode) => {
  expect(mountMode({ mount, path: "" })).toBe(mode);
  expect(sameMount(mount, { ...mount })).toBe(true);
});
