import type { SnapshotNavNode, VideoBundleManifest } from "@meridian/contracts/outputs";
import { createError } from "nitro/h3";
import { zipSiblingNames } from "../../shared/zip-paths.js";
import { streamZipEntries, type ZipEntry, zipTooLarge } from "../../shared/zip-stream.js";
import type { ObjectStorePort } from "../storage/index.js";
import type { createAuthorOutputs, OutputScope } from "./author-outputs.js";
import { outputNotFound, type Publication, type PublishedOutput } from "./publication.js";

const manifestPath = "manifest.json";
const sections = ["episodes", "scripts", "storyboards"] as const;
type Section = (typeof sections)[number];
type BundleItem = Awaited<ReturnType<Publication["inventory"]>>[number];

export function createVideoBundles(
  publication: Publication,
  author: Pick<ReturnType<typeof createAuthorOutputs>, "requireTarget">,
  objects: Pick<ObjectStorePort, "getStream">,
) {
  async function download(
    target: PublishedOutput["target"],
    snapshot: PublishedOutput["snapshot"],
  ) {
    const items = new Map(
      (await publication.inventory(snapshot.id)).map((item) => [item.itemKey, item]),
    );
    const mounts = new Map(snapshot.manifest.mountedSpaces.map((mount) => [mount.alias, mount]));
    const manifest: VideoBundleManifest = {
      formatVersion: 1,
      output: {
        id: target.id,
        title: target.title,
        description: target.config.description ?? null,
      },
      snapshot: {
        id: snapshot.id,
        versionNumber: snapshot.versionNumber,
        createdAt: snapshot.createdAt.toISOString(),
      },
      episodes: [],
      scripts: [],
      storyboards: [],
      assets: [],
      documents: [],
      mountedWorlds: [],
    };
    const files: { path: string; item: BundleItem }[] = [];
    function visit(nodes: SnapshotNavNode[], parent: string, section?: Section) {
      const names = zipSiblingNames(
        nodes.map((node) => ({
          name:
            node.kind === "document" &&
            (items.get(node.itemKey)?.filetype ?? "markdown") === "markdown"
              ? `${node.segment}.md`
              : node.segment,
          kind: "children" in node ? "folder" : "file",
        })),
        parent ? [] : [manifestPath],
      );
      nodes.forEach((node, index) => {
        const path = parent + names[index];
        if ("children" in node) {
          if (node.kind === "mount") {
            const mount = mounts.get(node.segment);
            if (!mount) throw new Error("Snapshot mount has no matching World");
            manifest.mountedWorlds.push({ ...mount, path });
          }
          const childSection =
            parent || node.kind === "mount"
              ? section
              : sections.find((candidate) => candidate === node.title);
          visit(node.children, `${path}/`, childSection);
        } else {
          const item = items.get(node.itemKey);
          if (!item) throw new Error("Snapshot navigation has no matching item");
          files.push({ path, item });
          const ref = { itemKey: item.itemKey, path, title: item.title };
          if (item.kind === "asset")
            manifest.assets.push({ ...ref, mime: item.mime, size: item.size });
          else {
            manifest.documents.push(ref);
            if (section) manifest[section].push(ref);
          }
        }
      });
    }

    visit(snapshot.manifest.navTree, "");
    const encoded = Buffer.from(JSON.stringify(manifest, null, 2));
    const bytes = files.reduce(
      (sum, { path, item }) => sum + (item.size ?? 0) + 2 * Buffer.byteLength(path) + 100,
      encoded.length,
    );
    if (zipTooLarge(bytes, files.length + 1))
      throw createError({
        statusCode: 413,
        message: "This release exceeds the size or file count one ZIP can hold",
      });

    async function* assetChunks(key: string) {
      const result = await objects.getStream(key);
      if (!result.ok) throw new Error(`Could not read snapshot asset: ${result.error.message}`);
      yield* result.value.stream;
    }

    const stream = streamZipEntries(
      (async function* (): AsyncGenerator<ZipEntry> {
        yield { name: manifestPath, chunks: [encoded] };
        for (const { path, item } of files) {
          if (item.kind === "asset") {
            if (item.storageKey === null) throw new Error("Snapshot asset has no storage key");
            yield { name: path, chunks: assetChunks(item.storageKey) };
          } else {
            const { markdown } = await publication.item(snapshot.id, item.itemKey, "document");
            if (markdown === null) throw new Error("Snapshot document has no content");
            yield { name: path, chunks: [Buffer.from(markdown)] };
          }
        }
      })(),
    );
    return { stream, filename: `${target.title}.zip` };
  }
  return {
    async public(credential: string) {
      const { target, snapshot } = await publication.resolve(credential);
      if (target.kind !== "video-export") return outputNotFound();
      return download(target, snapshot);
    },
    async author(scope: OutputScope) {
      const target = await author.requireTarget(scope, "read");
      if (target.kind !== "video-export") return outputNotFound();
      return download(target, await publication.snapshotFor(target));
    },
  };
}
