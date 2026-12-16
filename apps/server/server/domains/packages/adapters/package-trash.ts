import type { DocumentId } from "@meridian/contracts";
import { type AgentsLevel, agentsRootOf } from "@meridian/contracts/agents";
import {
  childrenOf,
  descendantsOf,
  LIVE,
  pathOf,
  SYSTEM_ACTOR,
  type TrashEntry,
  type TreeNode,
  type TreeProjection,
  type TreeRecord,
  type TreeWriter,
} from "@meridian/project-tree";
import { IMPORT_RECORD_PATH } from "../domain/import/import-record.js";
import {
  dependenciesOf,
  levelImports,
  reachableDependencies,
  unrequiredImports,
} from "../domain/import/level-imports.js";
import { PACKAGES_DIR } from "../domain/level-packages.js";
import { MANIFEST_PATH } from "../domain/mars.js";

export type PackageTrash = {
  removed: ReadonlyMap<string, string>;
  restored: ReadonlyMap<string, string>;
};

export async function reconcilePackageTrash(
  writer: TreeWriter,
  level: AgentsLevel,
  records: readonly TreeRecord[],
  before: () => TreeProjection,
  readText: (id: DocumentId) => Promise<string>,
): Promise<PackageTrash | undefined> {
  if (
    !records.some(({ type, draft }) => draft === null && (type === "delete" || type === "restore"))
  )
    return;

  const view = writer.view(LIVE);
  const root = `/${agentsRootOf(level).path}`;
  const prefix = `${root}/${PACKAGES_DIR}`;
  const folderOf = (projection: TreeProjection, node?: TreeNode) => {
    if (node?.kind !== "folder") return;
    const location = pathOf(projection, node);
    if (location === root) return "";
    if (location.startsWith(prefix) && !location.slice(prefix.length).includes("/"))
      return `${location.slice(root.length + 1)}/`;
  };
  const entries = (entry: TrashEntry) => new Set([entry.node, ...entry.cascade]);
  const current = new Set(view.trash.map(({ id }) => id));
  const deletedNodes = new Set(
    records.flatMap((record) =>
      record.type === "delete" && record.draft === null ? [record.node] : [],
    ),
  );
  const maybeRemoved = view.trash.filter(({ node }) => deletedNodes.has(node));
  if (
    !maybeRemoved.some((entry) =>
      [...entries(entry)].some((id) => folderOf(view, view.nodes.get(id)) !== undefined),
    ) &&
    !records.some(({ type, draft }) => type === "restore" && draft === null)
  )
    return;

  const prior = before();
  const oldTrash = new Set(prior.trash.map(({ id }) => id));
  const removed = new Map<string, string>();
  const restored = new Map<string, string>();
  const removedFolders = new Map<string, string>();
  for (const entry of maybeRemoved) {
    if (oldTrash.has(entry.id)) continue;
    for (const id of entries(entry)) {
      if (!view.nodes.get(id)?.trashed) continue;
      const node = prior.nodes.get(id);
      const folder = folderOf(prior, node);
      if (folder === undefined || node?.trashed) continue;
      removed.set(folder, entry.id);
      if (folder) removedFolders.set(id, entry.id);
    }
  }
  for (const entry of prior.trash) {
    if (current.has(entry.id)) continue;
    for (const id of entries(entry)) {
      const node = view.nodes.get(id);
      if (!node || node.trashed) continue;
      const folder = folderOf(view, node);
      if (folder !== undefined) restored.set(folder, entry.id);
    }
  }

  const firstRemoved = removedFolders.entries().next().value;
  if (firstRemoved) {
    const [removedId, orphanCause] = firstRemoved;
    const parent = prior.nodes.get(removedId)?.parent as string;
    const folders = childrenOf(prior, parent).flatMap((node) => {
      const folder = folderOf(prior, node);
      return folder ? [{ folder, node }] : [];
    });
    const texts = await Promise.all(
      folders.flatMap(({ folder, node }) =>
        childrenOf(prior, node.id).flatMap((child) =>
          child.kind === "document" &&
          !child.suffix &&
          child.filetype === "source" &&
          (child.name === IMPORT_RECORD_PATH || child.name === MANIFEST_PATH)
            ? [
                readText(child.id as DocumentId).then((text) => ({
                  folder,
                  path: folder + child.name,
                  text,
                })),
              ]
            : [],
        ),
      ),
    );
    const imports = (files: typeof texts) =>
      levelImports(level, {
        files: Object.fromEntries(files.map(({ path, text }) => [path, text])),
        problems: {},
        directories: [],
      });
    const { held, byFolder } = imports(texts);
    const { held: live } = imports(texts.filter(({ folder }) => !removed.has(folder)));
    const causes = new Map<string, string>();
    const edges = (level: typeof held, name: string) =>
      Object.keys(dependenciesOf(level.get(name)?.files ?? {}));
    for (const { folder, node } of folders) {
      const cause = removedFolders.get(node.id);
      if (!cause) continue;
      const deleted = byFolder.get(folder.slice(PACKAGES_DIR.length, -1));
      if (!deleted) continue;
      for (const dep of reachableDependencies(deleted.name, (name) =>
        name === deleted.name ? Object.keys(dependenciesOf(deleted.files)) : edges(held, name),
      )) {
        if (!causes.has(dep)) causes.set(dep, cause);
      }
    }
    const byName = new Map(folders.map(({ folder, node }) => [folder, node]));
    writer.transact(() => {
      for (const name of unrequiredImports(live, (name) => edges(live, name))) {
        const folder = `${PACKAGES_DIR}${live.get(name)?.folderName}/`;
        const node = byName.get(folder);
        if (!node || view.nodes.get(node.id)?.trashed) continue;
        const cause = causes.get(name) ?? orphanCause;
        writer.author(LIVE, SYSTEM_ACTOR, {
          type: "delete",
          node: node.id,
          attachedTo: cause,
          cascade: [
            node.id,
            ...descendantsOf(view, node.id).filter((id) => !view.nodes.get(id)?.trashed),
          ],
        });
        removed.set(folder, cause);
      }
    });
  }
  return { removed, restored };
}
