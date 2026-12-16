import type { DocumentId } from "@meridian/contracts";
import { type AgentsLevel, agentsRootOf } from "@meridian/contracts/agents";
import {
  childrenOf,
  descendantsOf,
  LIVE,
  pathOf,
  ROOT,
  SYSTEM_ACTOR,
  type TreeRecord,
  type TreeWriter,
} from "@meridian/project-tree";
import { IMPORT_RECORD_PATH } from "../domain/import/import-record.js";
import { dependenciesOf, levelImports, unrequiredImports } from "../domain/import/level-imports.js";
import { PACKAGES_DIR } from "../domain/level-packages.js";
import { MANIFEST_PATH } from "../domain/mars.js";

export async function attachUnusedPackages(
  writer: TreeWriter,
  level: AgentsLevel,
  records: readonly TreeRecord[],
  readText: (id: DocumentId) => Promise<string>,
) {
  const deletes = records.flatMap((record) =>
    record.type === "delete" && record.draft === null && !record.attachedTo ? [record.id] : [],
  );
  if (!deletes.length) return;

  const view = writer.view(LIVE);
  const { path } = agentsRootOf(level);
  const prefix = `/${path}/${PACKAGES_DIR}`;
  const trash = new Map(view.trash.map((entry) => [entry.id, entry]));
  const cause = deletes.findLast((id) => {
    const entry = trash.get(id);
    const node = entry && view.nodes.get(entry.node);
    if (node?.kind !== "folder" || !node.trashed) return false;
    const location = pathOf(view, node);
    return location.startsWith(prefix) && !location.slice(prefix.length).includes("/");
  });
  if (!cause) return;

  const mars = childrenOf(view, ROOT).find(
    (node) => node.kind === "folder" && !node.suffix && node.name === path,
  );
  const packages =
    mars &&
    childrenOf(view, mars.id).find(
      (node) => node.kind === "folder" && !node.suffix && `${node.name}/` === PACKAGES_DIR,
    );
  if (!packages) return;
  const folders = new Map(
    childrenOf(view, packages.id)
      .filter(({ kind }) => kind === "folder")
      .map((node) => [pathOf(view, node).slice(prefix.length), node]),
  );
  const files = Object.fromEntries(
    await Promise.all(
      [...folders].flatMap(([name, folder]) =>
        childrenOf(view, folder.id).flatMap((node) =>
          node.kind === "document" &&
          !node.suffix &&
          node.filetype === "source" &&
          (node.name === IMPORT_RECORD_PATH || node.name === MANIFEST_PATH)
            ? [
                readText(node.id as DocumentId).then((text) => [
                  `${PACKAGES_DIR}${name}/${node.name}`,
                  text,
                ]),
              ]
            : [],
        ),
      ),
    ),
  );
  const { held } = levelImports(level, { files, problems: {}, directories: [] });
  const edges = new Map(
    [...held].map(([name, { files }]) => [name, Object.keys(dependenciesOf(files))]),
  );
  const unused = unrequiredImports(held, (name) => edges.get(name) ?? []);
  writer.transact(() => {
    for (const name of unused) {
      const entry = held.get(name);
      const folder = entry && folders.get(entry.folderName);
      if (!folder) continue;
      writer.author(LIVE, SYSTEM_ACTOR, {
        type: "delete",
        node: folder.id,
        attachedTo: cause,
        cascade: [
          folder.id,
          ...descendantsOf(view, folder.id).filter((id) => !view.nodes.get(id)?.trashed),
        ],
      });
    }
  });
}
