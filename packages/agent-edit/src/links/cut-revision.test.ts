import type { CatalogDocument, LinkHolder } from "@meridian/contracts";
import { createHolderLinkScope } from "@meridian/markup/links";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import { expect, it } from "vitest";

import { cutRevision } from "./cut-revision.js";

const schema = buildDocumentSchema();
const chapter: CatalogDocument = {
  documentId: "00000000-0000-4000-8000-000000000001",
  owner: { workId: null },
  projectId: "p1",
  uri: "manuscript/book/ch2.md",
  presence: "live",
  readable: true,
  nameable: true,
};
const mapAsset = "00000000-0000-4000-8000-000000000002";
const scopeFor = (uri: string) =>
  createHolderLinkScope({ uri, projectId: "p1", view: { kind: "live" } } satisfies LinkHolder, {
    document: (id) => (id === chapter.documentId ? chapter : null),
    folder: () => null,
    folderAt: () => null,
    settlement: () => null,
    documentAt: (at) => (at === chapter.uri ? chapter : null),
    documentFor: (at) => (at === chapter.uri ? chapter : null),
    assetAddress: (id) => (id === mapAsset ? { kind: "path", path: "assets/map.png" } : null),
    assetFor: () => null,
  });
const version = new Uint8Array([1, 2, 3, 250]);

it("keeps a cut's revision bytes across releases", () => {
  const link = schema.nodes.paragraph.create(null, [
    schema.text("see "),
    schema.text("chapter two", [
      schema.marks.link.create({ href: "ch2.md", ref: `doc:${chapter.documentId}` }),
    ]),
  ]);
  const image = schema.nodes.paragraph.create(null, [
    schema.nodes.image.create({ src: `asset:${mapAsset}`, alt: "Map" }),
  ]);

  expect
    .soft(cutRevision({ version, blocks: [link] }, scopeFor("manuscript/book/ch1.md")), "link")
    .toBe("l1:ZsHCISuAS42hOZkYSIyn6G2lkiKGQCL6mf8OYnk2Ddc");
  expect
    .soft(
      cutRevision({ version, blocks: [image] }, scopeFor("manuscript/book/ch1.md")),
      "asset image",
    )
    .toBe("l1:Hp5lfFTKVK7lnoW0-MotzQeZWmRmGLJ81gK0U9orzUs");
  expect
    .soft(
      cutRevision({ version, blocks: [link] }, scopeFor("manuscript/book/𝔄 chapter.md")),
      "non-BMP holder",
    )
    .toBe("l1:QIt1uVp8-KCGsd6y_GJhqYugSLhzI2p2zihARnx8boU");
  expect
    .soft(
      cutRevision(
        { version: new Uint8Array(), blocks: [image, link] },
        scopeFor("manuscript/book/ch1.md"),
      ),
      "empty version",
    )
    .toBe("l1:rmFfrV8Zdp65DEuig4Y_3nFkc_9dworFwa9ddJj3C-M");
});
