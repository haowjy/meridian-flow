import type { DocumentId } from "@meridian/contracts";
import { type AgentsLevel, agentPackageOf, agentsRootOf } from "@meridian/contracts/agents";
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
import { chosenImport, IMPORT_RECORD_PATH } from "../domain/import/import-record.js";
import {
  dependenciesOf,
  type LevelImport,
  levelImports,
  reachableDependencies,
  unrequiredImports,
} from "../domain/import/level-imports.js";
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
  options?: { cascade?: boolean },
): Promise<PackageTrash | undefined> {
  if (
    !records.some(({ type, draft }) => draft === null && (type === "delete" || type === "restore"))
  )
    return;

  const view = writer.view(LIVE);
  const root = `/${agentsRootOf(level).path}`;
  const folderOf = (projection: TreeProjection, node?: TreeNode) => {
    if (node?.kind !== "folder") return;
    const location = pathOf(projection, node);
    if (location === root) return "";
    if (!location.startsWith(`${root}/`)) return;
    const pkg = agentPackageOf(location.slice(root.length + 1));
    if (pkg?.file === "") return pkg.folder;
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
  const removedFolders = new Map<string, { folder: string; cause: string }>();
  const restoredFolders = new Map<string, string>();
  for (const entry of maybeRemoved) {
    if (oldTrash.has(entry.id)) continue;
    for (const id of entries(entry)) {
      if (!view.nodes.get(id)?.trashed) continue;
      const node = prior.nodes.get(id);
      const folder = folderOf(prior, node);
      if (folder === undefined || node?.trashed) continue;
      removed.set(folder, entry.id);
      if (folder) removedFolders.set(id, { folder, cause: entry.id });
    }
  }
  for (const entry of prior.trash) {
    if (current.has(entry.id)) continue;
    for (const id of entries(entry)) {
      const node = view.nodes.get(id);
      if (!node || node.trashed) continue;
      const folder = folderOf(view, node);
      if (folder === undefined) continue;
      if (folder) restoredFolders.set(id, entry.id);
      else restored.set(folder, entry.id);
    }
  }

  if (options?.cascade === false) {
    for (const [id, entryId] of restoredFolders) {
      const folder = folderOf(view, view.nodes.get(id));
      if (folder !== undefined) restored.set(folder, entryId);
    }
    return { removed, restored };
  }

  const anchorId = removedFolders.keys().next().value ?? restoredFolders.keys().next().value;
  if (!anchorId) return { removed, restored };

  const packagesParent = (prior.nodes.get(anchorId) ?? view.nodes.get(anchorId))?.parent;
  if (!packagesParent) return { removed, restored };

  const readFolder = async (
    projection: TreeProjection,
    node: TreeNode,
    folder: string,
    includeMembers?: ReadonlySet<string>,
  ): Promise<LevelImport> => {
    const kids = childrenOf(projection, node.id, Boolean(includeMembers)).filter(
      (child) =>
        child.kind === "document" &&
        !child.suffix &&
        child.filetype === "source" &&
        !child.purged &&
        (child.name === IMPORT_RECORD_PATH || child.name === MANIFEST_PATH) &&
        (!includeMembers || includeMembers.has(child.id)),
    );
    const texts = await Promise.all(
      kids.map(
        async (child) => [folder + child.name, await readText(child.id as DocumentId)] as const,
      ),
    );
    const { byFolder } = levelImports(level, {
      files: Object.fromEntries(texts),
      problems: {},
      directories: [folder.slice(0, -1)],
    });
    return (
      byFolder.get(folder) ?? {
        name: agentPackageOf(folder)?.folder.slice("packages/".length, -1) ?? folder,
        folder,
        record: undefined,
        text: "",
        files: {},
      }
    );
  };

  type NodeImport = { node: TreeNode; info: LevelImport; priorFolder?: string };

  const liveNow = await Promise.all(
    childrenOf(view, packagesParent).flatMap((node) => {
      const folder = folderOf(view, node);
      if (!folder) return [];
      const priorNode = prior.nodes.get(node.id);
      const priorFolder = priorNode && !priorNode.trashed ? folderOf(prior, priorNode) : undefined;
      return [
        readFolder(view, node, priorFolder ?? folder).then(
          (info): NodeImport => ({ node, info, priorFolder }),
        ),
      ];
    }),
  );

  // 1. A newly restored non-chosen dependency whose name is already held by a live folder
  //    stays in Trash so Undo never creates a suffixed twin of a dependency.
  const retrash = new Set<string>();
  const keptLive: NodeImport[] = [];
  const heldNames = new Set(
    liveNow.filter(({ node }) => !restoredFolders.has(node.id)).map(({ info }) => info.name),
  );
  for (const item of liveNow) {
    if (
      restoredFolders.has(item.node.id) &&
      item.info.record &&
      !chosenImport(item.info.record) &&
      heldNames.has(item.info.name)
    ) {
      retrash.add(item.node.id);
      restoredFolders.delete(item.node.id);
      continue;
    }
    heldNames.add(item.info.name);
    keptLive.push(item);
  }

  // 2. Any non-chosen live import no longer required by a live chosen import is trashed.
  const liveByName = new Map<string, NodeImport>();
  for (const item of keptLive) {
    const previous = liveByName.get(item.info.name);
    if (!previous || (!previous.info.record && item.info.record))
      liveByName.set(item.info.name, item);
  }
  const liveDeps = (name: string) =>
    Object.keys(dependenciesOf(liveByName.get(name)?.info.files ?? {}));
  const liveMap = new Map([...liveByName].map(([name, { info }]) => [name, info]));
  const unrequired = unrequiredImports(liveMap, liveDeps);

  const cascadeDeletes: Array<{ node: TreeNode; folder: string; cause: string }> = [];
  if (unrequired.length > 0) {
    const causes = new Map<string, string>();
    const firstRemoved = removedFolders.values().next().value;
    if (firstRemoved) {
      const priorRemoved = await Promise.all(
        [...removedFolders].flatMap(([id, { folder, cause }]) => {
          const node = prior.nodes.get(id);
          return node ? [readFolder(prior, node, folder).then((info) => ({ info, cause }))] : [];
        }),
      );
      const allPrior = new Map<string, LevelImport>(liveMap);
      for (const { info } of priorRemoved) allPrior.set(info.name, info);
      const priorDeps = (name: string) =>
        Object.keys(dependenciesOf(allPrior.get(name)?.files ?? {}));
      for (const { info, cause } of priorRemoved) {
        for (const dep of reachableDependencies(info.name, (name) =>
          name === info.name ? Object.keys(dependenciesOf(info.files)) : priorDeps(name),
        )) {
          if (!causes.has(dep)) causes.set(dep, cause);
        }
      }
    }
    for (const name of unrequired) {
      const item = liveByName.get(name);
      if (!item) continue;
      if (restoredFolders.has(item.node.id)) {
        retrash.add(item.node.id);
        restoredFolders.delete(item.node.id);
      } else if (firstRemoved) {
        const cause = causes.get(name) ?? firstRemoved.cause;
        cascadeDeletes.push({
          node: item.node,
          folder: item.priorFolder ?? item.info.folder,
          cause,
        });
      }
      liveByName.delete(name);
    }
  }

  // 3. Any missing dependency in the closure of the package folders this commit restored
  //    is restored from Trash (newest entry first), transitively, together with its publication.
  //    A commit that only deletes never restores anything.
  const queue: string[] = [];
  const seenRequired = new Set<string>();
  if (restoredFolders.size > 0) {
    for (const item of keptLive) {
      if (!restoredFolders.has(item.node.id)) continue;
      const deps = (name: string) =>
        name === item.info.name ? Object.keys(dependenciesOf(item.info.files)) : liveDeps(name);
      for (const dep of reachableDependencies(item.info.name, deps)) {
        if (!liveByName.has(dep) && !seenRequired.has(dep)) {
          seenRequired.add(dep);
          queue.push(dep);
        }
      }
    }
  }

  const toRestore: TreeNode[] = [];
  if (queue.length > 0) {
    const trashedByName = new Map<string, { node: TreeNode; entryId: string; deps: string[] }>();
    for (let i = view.trash.length - 1; i >= 0; i--) {
      const entry = view.trash[i];
      const memberSet = entries(entry);
      const trashedFolders = [...memberSet].flatMap((id) => {
        const node = view.nodes.get(id);
        if (
          node?.kind !== "folder" ||
          node.parent !== packagesParent ||
          !node.trashed ||
          node.purged
        )
          return [];
        const folder = folderOf(view, node);
        return folder ? [{ node, folder }] : [];
      });
      const infos = await Promise.all(
        trashedFolders.map(({ node, folder }) =>
          readFolder(view, node, folder, memberSet).then((info) => ({ node, info })),
        ),
      );
      for (const { node, info } of infos) {
        if (!trashedByName.has(info.name)) {
          trashedByName.set(info.name, {
            node,
            entryId: entry.id,
            deps: Object.keys(dependenciesOf(info.files)),
          });
        }
      }
    }
    while (queue.length > 0) {
      const dep = queue.shift() as string;
      if (liveByName.has(dep)) continue;
      const candidate = trashedByName.get(dep);
      if (!candidate) continue;
      toRestore.push(candidate.node);
      restoredFolders.set(candidate.node.id, candidate.entryId);
      liveByName.set(dep, {
        node: candidate.node,
        info: {
          name: dep,
          folder: "",
          record: undefined,
          text: "",
          files: {},
        },
      });
      for (const nextDep of candidate.deps) {
        if (!liveByName.has(nextDep) && !seenRequired.has(nextDep)) {
          seenRequired.add(nextDep);
          queue.push(nextDep);
        }
      }
    }
  }

  if (retrash.size > 0 || cascadeDeletes.length > 0 || toRestore.length > 0) {
    writer.transact(() => {
      for (const id of retrash) {
        if (!writer.view(LIVE).nodes.get(id)?.trashed) writer.delete(LIVE, SYSTEM_ACTOR, id);
      }
      for (const { node, folder, cause } of cascadeDeletes) {
        const currentView = writer.view(LIVE);
        if (currentView.nodes.get(node.id)?.trashed) continue;
        writer.author(LIVE, SYSTEM_ACTOR, {
          type: "delete",
          node: node.id,
          attachedTo: cause,
          cascade: [
            node.id,
            ...descendantsOf(currentView, node.id).filter(
              (id) => !currentView.nodes.get(id)?.trashed,
            ),
          ],
        });
        removed.set(folder, cause);
      }
      for (const node of toRestore) {
        if (writer.view(LIVE).nodes.get(node.id)?.trashed)
          writer.restore(LIVE, SYSTEM_ACTOR, node.id);
      }
    });
  }

  const finalView = writer.view(LIVE);
  for (const [id, entryId] of restoredFolders) {
    const node = finalView.nodes.get(id);
    if (!node || node.trashed) continue;
    const folder = folderOf(finalView, node);
    if (folder !== undefined) restored.set(folder, entryId);
  }

  return { removed, restored };
}
