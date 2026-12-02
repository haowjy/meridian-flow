import type { SnapshotNavNode, WebGameManifest } from "@meridian/contracts/outputs";
import { classifyFiletype } from "@meridian/contracts/protocol";
import { createError } from "nitro/h3";
import { outputNotFound, type Publication } from "../publication.js";

const html = /\.html?$/i;

export async function webGameManifest(
  publication: Publication,
  credential: string,
): Promise<WebGameManifest> {
  const { target, snapshot } = await publication.resolve(credential);
  if (target.kind !== "web-game") return outputNotFound();
  const inventory = new Map(
    (await publication.inventory(snapshot.id)).map((item) => [item.itemKey, item]),
  );
  const assets: WebGameManifest["assets"] = [];
  const codeFiles: WebGameManifest["codeFiles"] = [];
  const dataDocuments: WebGameManifest["dataDocuments"] = [];
  const htmlFiles: WebGameManifest["codeFiles"] = [];
  const root = `/api/public/outputs/${encodeURIComponent(credential)}`;
  function visit(nodes: SnapshotNavNode[], parent: string) {
    for (const node of nodes) {
      const path = parent + node.segment;
      if ("children" in node) {
        visit(node.children, `${path}/`);
        continue;
      }
      const { itemKey } = node;
      const item = inventory.get(itemKey);
      if (!item) throw new Error("Snapshot navigation has no matching item");
      const category = item.kind === "asset" ? "assets" : "items";
      const url = `${root}/${category}/${encodeURIComponent(itemKey)}?snapshotId=${snapshot.id}`;
      const file = { itemKey, path, url };
      if (item.kind === "asset") {
        assets.push({ ...file, mime: item.mime, size: item.size });
        continue;
      }
      const format = classifyFiletype(item.filetype);
      const isCode = format.kind === "tracked" && format.schemaType === "code";
      if (isCode || item.filetype === "text") {
        codeFiles.push(file);
        if (isCode && html.test(item.title)) htmlFiles.push(file);
      } else dataDocuments.push(file);
    }
  }
  visit(snapshot.manifest.navTree, "");
  const { entryPath } = snapshot.manifest;
  const entry =
    entryPath !== undefined
      ? htmlFiles.find((file) => file.path === entryPath.replace(/^\//, ""))
      : (htmlFiles.find((file) => file.path === "app/index.html") ??
        htmlFiles.find((file) => file.path === "index.html") ??
        htmlFiles[0]);
  if (!entry)
    throw createError({
      statusCode: 422,
      message: "This release has no matching HTML entry document",
    });
  return { snapshotId: snapshot.id, entryItemKey: entry.itemKey, codeFiles, dataDocuments, assets };
}
