/**
 * ContextFS's tree writes in one source: each is one `treeListStore.submit` on the source's list,
 * made in the caller's transaction at the call. The path is resolved against the list's own copy
 * inside `make`, under the list owner's write key. A write answers with what the replay shows afterwards
 * (final names, and paths whose segments carry a twin's `~id`); a refusal makes no record. No
 * write is refused for a name a sibling has: it makes a twin (rule 14).
 */

import type { DocumentId, DraftId } from "@meridian/contracts";
import type { ContextSiblingPosition, Filetype } from "@meridian/contracts/protocol";
import { childAtSegment, loroRoomName, readSegment } from "@meridian/contracts/protocol";
import type { ImageDimensions } from "@meridian/contracts/threads";
import type { Database } from "@meridian/database";
import { documents } from "@meridian/database/schema";
import {
  type Actor,
  agentActor,
  type BlobRef,
  childrenOf,
  LIVE,
  newId,
  ROOT,
  SYSTEM_ACTOR,
  segmentOf,
  shownName,
  type TreeNode,
  type TreeProjection,
  type TreeRecord,
  type TreeRecordInput,
  type TreeWriter,
  userActor,
  type View,
} from "@meridian/project-tree";
import { eq } from "drizzle-orm";
import { generateNKeysBetween } from "fractional-indexing";
import type { OwnerFate } from "../../../../shared/draft-owner.js";
import { currentDrizzleDb } from "../../../../shared/drizzle-transaction.js";
import { Err, Ok, type Result } from "../../../../shared/result.js";
import type { DocumentCreationMetadata } from "../../../tree/index.js";
import {
  type ListWriter,
  readTreeOwnerFate,
  type TreeList,
  type TreeListStore,
  TreeRefusal,
} from "../../../tree/index.js";
import type { AdapterFault, TreeScope } from "../../ports/context-adapter.js";
import type { WriteProvenance } from "../../ports/context-port.js";

export function actorOf(origin: WriteProvenance | undefined): Actor {
  if (origin?.type === "agent") return agentActor(origin.threadId, origin.turnId);
  if (origin?.type === "human") return userActor(origin.userId);
  return SYSTEM_ACTOR;
}

export function viewOfDraft(draftId: DraftId | null): View {
  return draftId === null ? LIVE : { draft: draftId };
}

export type TreeWriteTarget = { view: View; actor: Actor };

function childNamed(
  projection: TreeProjection,
  parent: string,
  segment: string,
  level?: "folder",
): TreeNode | undefined {
  return childAtSegment(
    childrenOf(projection, parent).filter((node) => node.kind !== "mount"),
    segment,
    level,
  );
}

function pathOf(projection: TreeProjection, id: string): string[] {
  const names: string[] = [];
  for (
    let node = projection.nodes.get(id);
    node;
    node = node.parent === ROOT ? undefined : projection.nodes.get(node.parent)
  )
    names.unshift(segmentOf(node));
  return names;
}

function ensureFolders(
  writer: TreeWriter,
  target: TreeWriteTarget,
  dir: readonly string[],
  from: string,
  made: MadeFolder[] = [],
): string {
  let parent = from;
  for (const segment of dir) {
    const existing = childNamed(writer.view(target.view), parent, segment, "folder");
    if (existing) {
      parent = existing.id;
      continue;
    }
    const created = writer.create(target.view, target.actor, {
      kind: "folder",
      name: readSegment(segment).name,
      parent,
    });
    made.push({ record: created.id, node: created.node });
    parent = created.node;
  }
  return parent;
}

function findFolder(projection: TreeProjection, dir: readonly string[]): string | null {
  let parent = ROOT;
  for (const segment of dir) {
    const existing = childNamed(projection, parent, segment, "folder");
    if (!existing) return null;
    parent = existing.id;
  }
  return parent;
}

function indexAt(
  projection: TreeProjection,
  parent: string,
  position: ContextSiblingPosition | undefined,
  moving?: string,
): number {
  const siblings = childrenOf(projection, parent).filter((node) => node.id !== moving);
  if (!position || position.kind === "end") return siblings.length;
  if (position.kind === "start") return 0;
  if (!("siblingId" in position)) return siblings.length;
  const at = siblings.findIndex((node) => node.id === position.siblingId);
  if (at < 0) return siblings.length;
  return position.kind === "before" ? at : at + 1;
}

export type MadeFolder = { record: string; node: string };

export type CreatedNode = {
  id: string;
  record: string;
  folders: MadeFolder[];
  name: string;
  path: string[];
};

export type InsertedTrees = { landed: ReadonlyMap<string, string>; folders: string[] };

export type NewNode =
  | { kind: "folder"; id: string; filename: string; children: readonly NewNode[] }
  | {
      kind: "document";
      id: string;
      filename: string;
      filetype: Filetype;
      metadata?: DocumentCreationMetadata;
    }
  | {
      kind: "file";
      id: string;
      filename: string;
      blob: BlobRef;
      hasPreview?: boolean;
      imageDimensions?: ImageDimensions | null;
      previewDimensions?: ImageDimensions | null;
      metadata?: DocumentCreationMetadata;
    };

export interface SourceTree {
  create(
    target: TreeWriteTarget,
    input: {
      dir: readonly string[];
      filename: string;
      kind: "document" | "file";
      filetype?: Filetype;
      blob?: BlobRef;
      id?: string;
      into?: string;
      provisional?: boolean;
      position?: ContextSiblingPosition;
      metadata?: DocumentCreationMetadata;
      hasPreview?: boolean;
      imageDimensions?: ImageDimensions | null;
      previewDimensions?: ImageDimensions | null;
    },
  ): Promise<Result<CreatedNode, AdapterFault>>;
  find(
    target: TreeWriteTarget,
    dir: readonly string[],
    filename: string,
    into?: string,
  ): Promise<{ id: string; kind: "document" | "file" | "folder"; path: string } | null>;
  insertTree(
    target: TreeWriteTarget,
    input: {
      trees: readonly {
        dir: readonly string[];
        parent?: { folderId: string; createFolders: readonly string[] };
        roots: readonly NewNode[];
      }[];
      position?: ContextSiblingPosition;
    },
  ): Promise<Result<InsertedTrees, AdapterFault>>;
  run<T>(
    target: TreeWriteTarget,
    make: (scope: TreeScope, fate: OwnerFate) => { result: T; refused?: boolean },
    checkClosedOwners?: boolean,
  ): Promise<T>;
  read<T>(
    view: View,
    read: (scope: Pick<TreeScope, "list" | "writer" | "root" | "view">) => T,
  ): Promise<T>;
}

export function createSourceTree(deps: {
  store: Pick<TreeListStore, "submit" | "read">;
  db: Database;
  list: TreeList;
  visiblePath?: (path: string) => boolean;
}): SourceTree {
  const lists = [deps.list];
  const list = loroRoomName({ kind: "tree", list: deps.list });
  const visible = (projection: TreeProjection, id: string) =>
    deps.visiblePath?.(pathOf(projection, id).join("/")) ?? true;

  async function write<T>(
    lists: readonly TreeList[],
    make: (copies: readonly ListWriter[]) => Result<T, AdapterFault>,
  ): Promise<Result<T, AdapterFault>> {
    try {
      const { result } = await deps.store.submit({
        lists,
        make: (copies) => {
          const made = make(copies);
          if (!made.ok) throw new TreeRefusal(made.error);
          return made;
        },
      });
      return result;
    } catch (cause) {
      if (cause instanceof TreeRefusal) return Err(cause.reason as AdapterFault);
      throw cause;
    }
  }

  const filePatch = (input: {
    metadata?: DocumentCreationMetadata;
    hasPreview?: boolean;
    imageDimensions?: ImageDimensions | null;
    previewDimensions?: ImageDimensions | null;
  }) => ({
    ...(input.metadata ? { metadata: input.metadata } : {}),
    ...(input.hasPreview ? { hasPreview: true } : {}),
    ...(input.imageDimensions
      ? { imageWidth: input.imageDimensions.width, imageHeight: input.imageDimensions.height }
      : {}),
    ...(input.previewDimensions
      ? {
          previewWidth: input.previewDimensions.width,
          previewHeight: input.previewDimensions.height,
        }
      : {}),
  });

  const annotateTree = async (nodes: readonly NewNode[]): Promise<void> => {
    for (const node of nodes) {
      if (node.kind === "folder") await annotateTree(node.children);
      else {
        const patch =
          node.kind === "file" ? filePatch(node) : node.metadata ? { metadata: node.metadata } : {};
        if (Object.keys(patch).length > 0)
          await currentDrizzleDb(deps.db)
            .update(documents)
            .set(patch)
            .where(eq(documents.id, node.id as DocumentId));
      }
    }
  };

  return {
    async create(target, input) {
      const result = await write<CreatedNode>(lists, ([{ writer }]) => {
        const folders: MadeFolder[] = [];
        const parent =
          input.into === undefined
            ? ensureFolders(writer, target, input.dir, ROOT, folders)
            : input.into;
        const projection = writer.view(target.view);
        if (!visible(projection, parent)) return Err({ code: "not_found" });
        const index = indexAt(projection, parent, input.position);
        const created = writer.create(target.view, target.actor, {
          kind: input.kind,
          name: input.filename,
          parent,
          index,
          ...(input.id ? { node: input.id } : {}),
          ...(input.provisional ? { provisional: true as const } : {}),
          ...(input.kind === "document"
            ? { filetype: input.filetype as Filetype }
            : { blob: input.blob }),
        } as Parameters<TreeWriter["create"]>[2]);
        const shown = writer.view(target.view);
        return Ok({
          id: created.node,
          record: created.id,
          folders,
          name: shown.nodes.get(created.node)?.name ?? input.filename,
          path: pathOf(shown, created.node),
        });
      });
      if (result.ok) {
        const patch = filePatch(input);
        if (Object.keys(patch).length > 0)
          await currentDrizzleDb(deps.db)
            .update(documents)
            .set(patch)
            .where(eq(documents.id, result.value.id as DocumentId));
      }
      return result;
    },

    async find(target, dir, leaf, into) {
      return deps.store.read({
        lists,
        view: ([{ writer }]) => {
          const projection = writer.view(target.view);
          const parent = into ?? findFolder(projection, dir);
          const found = parent === null ? undefined : childNamed(projection, parent, leaf);
          return found && found.kind !== "mount" && visible(projection, found.id)
            ? { id: found.id, kind: found.kind, path: pathOf(projection, found.id).join("/") }
            : null;
        },
      });
    },

    async insertTree(target, input) {
      const result = await write<InsertedTrees>(lists, ([{ writer }]) => {
        const projection = writer.view(target.view);
        const records: TreeRecord[] = [];
        const made: MadeFolder[] = [];
        const siblingsByParent = new Map<string, string[]>();
        const createdFolders = new Map<string, Map<string, string>>();
        const createdPaths = new Map<string, string[]>();
        const ranksOf = (parentId: string) => {
          let ranks = siblingsByParent.get(parentId);
          if (!ranks) {
            ranks = childrenOf(projection, parentId).map((node) => node.rank);
            siblingsByParent.set(parentId, ranks);
          }
          return ranks;
        };
        const ensurePlannedFolders = (dir: readonly string[], from: string): string => {
          let parent = from;
          for (const segment of dir) {
            const existing = childNamed(projection, parent, segment, "folder");
            if (existing) {
              parent = existing.id;
              continue;
            }
            const name = shownName("folder", readSegment(segment).name);
            const planned = createdFolders.get(parent)?.get(name);
            if (planned) {
              parent = planned;
              continue;
            }
            const ranks = ranksOf(parent);
            const [rank] = generateNKeysBetween(ranks[ranks.length - 1] ?? null, null, 1);
            ranks.push(rank as string);
            const node = newId();
            const record = writer.prepare(target.view, target.actor, {
              type: "create",
              kind: "folder",
              node,
              name,
              parent,
              rank: rank as string,
            });
            records.push(record);
            made.push({ record: record.id, node });
            let byName = createdFolders.get(parent);
            if (!byName) {
              byName = new Map();
              createdFolders.set(parent, byName);
            }
            byName.set(name, node);
            const parentPath = createdPaths.get(parent) ?? pathOf(projection, parent);
            createdPaths.set(node, [...parentPath, name]);
            parent = node;
          }
          return parent;
        };
        const groups = input.trees.map((tree) => ({
          roots: tree.roots,
          parent: tree.parent
            ? ensurePlannedFolders(tree.parent.createFolders, tree.parent.folderId)
            : ensurePlannedFolders(tree.dir, ROOT),
        }));
        const ids: string[] = [];
        for (const group of groups) {
          const parentPath = createdPaths.get(group.parent) ?? pathOf(projection, group.parent);
          if (deps.visiblePath && !deps.visiblePath(parentPath.join("/")))
            return Err({ code: "not_found" });
          const ranks = ranksOf(group.parent);
          const at =
            !input.position || input.position.kind === "end"
              ? ranks.length
              : Math.min(indexAt(projection, group.parent, input.position), ranks.length);
          const rootRanks = generateNKeysBetween(
            ranks[at - 1] ?? null,
            ranks[at] ?? null,
            group.roots.length,
          );
          ranks.splice(at, 0, ...rootRanks);
          const put = (node: NewNode, parentId: string, rank: string) => {
            ids.push(node.id);
            records.push(
              writer.prepare(target.view, target.actor, {
                type: "create",
                kind: node.kind,
                node: node.id,
                name: node.filename,
                parent: parentId,
                rank,
                ...(node.kind === "document" ? { filetype: node.filetype } : {}),
                ...(node.kind === "file" ? { blob: node.blob } : {}),
              } as TreeRecordInput),
            );
            if (node.kind !== "folder") return;
            const childRanks = generateNKeysBetween(null, null, node.children.length);
            for (const [index, child] of node.children.entries())
              put(child, node.id, childRanks[index] as string);
          };
          for (const [index, root] of group.roots.entries())
            put(root, group.parent, rootRanks[index] as string);
        }
        if (records.length > 0) writer.appendAll(records, []);
        const landed = writer.view(target.view);
        return Ok({
          landed: new Map(ids.map((id) => [id, pathOf(landed, id).join("/")])),
          folders: made.map((folder) => folder.node),
        });
      });
      if (result.ok) await annotateTree(input.trees.flatMap((tree) => [...tree.roots]));
      return result;
    },

    async run<T>(
      target: TreeWriteTarget,
      make: (scope: TreeScope, fate: OwnerFate) => { result: T; refused?: boolean },
      checkClosedOwners?: boolean,
    ) {
      const root = ROOT;
      const fate = checkClosedOwners ? await readTreeOwnerFate(deps.db, deps.list) : null;
      try {
        const { result } = await deps.store.submit({
          lists,
          make: ([{ writer }]) => {
            const made = make({ list, writer, view: target.view, actor: target.actor, root }, fate);
            if (made.refused) throw new TreeRefusal(made.result);
            return made;
          },
        });
        return result.result;
      } catch (cause) {
        if (cause instanceof TreeRefusal) return cause.reason as T;
        throw cause;
      }
    },

    async read(view, read) {
      const root = ROOT;
      return deps.store.read({
        lists,
        view: ([{ writer }]) => read({ list, writer, view, root }),
      });
    },
  };
}
