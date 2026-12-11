import type { DocumentId, DraftId, UserId } from "@meridian/contracts";
import { COMMENT_FOLDER } from "@meridian/contracts/address";
import { type ContextSiblingPosition, renderFilename } from "@meridian/contracts/protocol";
import { LIVE, userActor } from "@meridian/project-tree";
import { runAfterDrizzleCommit } from "../../../../shared/drizzle-transaction.js";
import { Err, Ok, type Result } from "../../../../shared/result.js";
import {
  type CollabDomain,
  createCopyIdentityMap,
  type DocumentCreationAggregate,
  type EffectiveDocumentReader,
} from "../../../collab/index.js";
import { NodeIdRefusedError } from "../../../tree/index.js";
import type { AdapterFault } from "../../ports/context-adapter.js";
import type {
  CopiedContent,
  CopyCreatedEntry,
  CopyOutcome,
  CopyPlan,
  CopySourceEntry,
  CopySourceFile,
  PlannedCopyFile,
  PlannedCopyNode,
} from "../../ports/context-copy.js";
import { type NewNode, type SourceTree, viewOfDraft } from "./tree-writes.js";

export interface CopyTreeDeps {
  writes: SourceTree;
  documentCreation: Pick<DocumentCreationAggregate, "createDocuments">;
  documentSync: Pick<
    CollabDomain,
    "installSeeds" | "refreshDocumentProjection" | "documentDerivations"
  >;
  userId: string;
  holderUri(path: string): string;
  folderUri(path: string): string;
}

export function planCopyTree(
  deps: CopyTreeDeps,
  input: { dir: readonly string[]; roots: readonly CopySourceEntry[] },
): CopyPlan {
  const explicit = new Set<string>();
  const owners = new Map<string, string>();
  const index = (roots: readonly CopySourceEntry[]) => {
    for (const root of roots) {
      if (root.kind === "folder") index(root.children);
      else {
        explicit.add(root.documentId);
        for (const comment of root.ownedComments ?? [])
          owners.set(comment.documentId, root.documentId);
      }
    }
  };
  index(input.roots);
  const collect = (
    roots: readonly CopySourceEntry[],
    top: boolean,
  ): {
    roots: CopySourceEntry[];
    comments: CopySourceFile[];
  } => {
    const entries = roots.map(
      (root): CopySourceEntry =>
        root.kind === "folder"
          ? { ...root, children: collect(root.children, false).roots }
          : { ...root, commentOwnerId: owners.get(root.documentId) ?? root.commentOwnerId },
    );
    const comments = roots.flatMap((root) =>
      root.kind === "file"
        ? (root.ownedComments ?? []).filter((comment) => !explicit.has(comment.documentId))
        : [],
    );
    if (!comments.length) return { roots: entries, comments };
    const folder = entries.find((root) => root.kind === "folder" && root.name === COMMENT_FOLDER);
    if (folder?.kind === "folder") folder.children.push(...comments);
    else if (top) return { roots: entries, comments };
    else
      entries.push({
        kind: "folder",
        name: COMMENT_FOLDER,
        folderId: crypto.randomUUID(),
        path: "",
        uri: "",
        implicit: true,
        children: comments,
      });
    return { roots: entries, comments: [] };
  };
  const ready = collect(input.roots, true);
  const roots = planLevel(deps, [...input.dir], ready.roots);
  const comments = planLevel(deps, [...input.dir, COMMENT_FOLDER], ready.comments).filter(
    (node): node is PlannedCopyFile => node.kind === "file",
  );
  return treePlan(input.dir, roots, comments);
}

function treePlan(
  dir: readonly string[],
  planned: readonly PlannedCopyNode[],
  comments: readonly PlannedCopyFile[],
): CopyPlan {
  const nodes = [...flatten(planned), ...comments];
  const identity = createCopyIdentityMap({
    documents: nodes.flatMap((node) =>
      node.kind === "file"
        ? [
            {
              sourceDocumentId: node.source.documentId,
              sourceUri: node.source.uri,
              documentId: node.id,
              uri: node.uri,
            },
          ]
        : [],
    ),
    folders: nodes.flatMap((node) =>
      node.kind === "folder" && !node.source.implicit
        ? [
            {
              sourceFolderId: node.source.folderId,
              sourceUri: node.source.uri,
              folderId: node.id,
              uri: node.uri,
            },
          ]
        : [],
    ),
  });
  return {
    dir,
    roots: planned,
    comments,
    map: identity,
    documents: nodes.filter(
      (node): node is PlannedCopyFile => node.kind === "file" && node.source.fileType === null,
    ),
  };
}

export async function insertPlannedTrees(
  deps: CopyTreeDeps,
  inputs: readonly {
    plan: CopyPlan;
    contents: ReadonlyMap<string, CopiedContent>;
    parent?: { folderId: string; createFolders: readonly string[] };
  }[],
  position?: ContextSiblingPosition,
  draft?: {
    draftId: DraftId;
    documentSync: Pick<EffectiveDocumentReader, "writeWorkCreatedContent">;
  },
): Promise<Result<CopyOutcome, AdapterFault>> {
  const trees: Parameters<SourceTree["insertTree"]>[1]["trees"][number][] = [];
  const bound = new Map<string, CopiedContent>();
  const documents = inputs.flatMap(({ plan }) => [...plan.documents]);
  for (const { plan, contents, parent } of inputs) {
    const add = (roots: readonly PlannedCopyNode[], sidecars: boolean) => {
      const tree = toNewTree(roots, contents);
      if (!tree.ok) return tree;
      const dir = sidecars ? [...plan.dir, COMMENT_FOLDER] : plan.dir;
      const into =
        parent && sidecars
          ? { ...parent, createFolders: [...parent.createFolders, COMMENT_FOLDER] }
          : parent;
      trees.push({ dir, ...(into ? { parent: into } : {}), roots: tree.value.roots });
      for (const [id, content] of tree.value.contents) bound.set(id, content);
      return tree;
    };
    const tree = add(plan.roots, false);
    if (!tree.ok) return tree;
    if (plan.comments?.length) {
      const comments = add(plan.comments, true);
      if (!comments.ok) return comments;
    }
  }
  const entries = (landed: ReadonlyMap<string, string>) =>
    inputs.flatMap(({ plan }) => entriesOf([...plan.roots, ...(plan.comments ?? [])], landed));
  if (draft) {
    const { draftId } = draft;
    try {
      const inserted = await deps.writes.insertTree(
        { view: viewOfDraft(draftId), actor: userActor(deps.userId) },
        { trees, ...(position ? { position } : {}) },
      );
      if (!inserted.ok) return inserted;
      await draft.documentSync.writeWorkCreatedContent(
        draftId,
        [...bound].flatMap(([documentId, content]) =>
          content.content
            ? [{ documentId: documentId as DocumentId, content: content.content }]
            : [],
        ),
        { type: "user", actorUserId: deps.userId as UserId },
      );
      return Ok({
        kind: "copied",
        entries: entries(inserted.value.landed),
        folders: inserted.value.folders,
      });
    } catch (error) {
      if (error instanceof NodeIdRefusedError) return Err({ code: "conflict" });
      throw error;
    }
  }
  let refusal: AdapterFault | null = null;
  let landed: ReadonlyMap<string, string> = new Map();
  let folders: string[] = [];
  let created: Awaited<ReturnType<DocumentCreationAggregate["createDocuments"]>>;
  try {
    created = await deps.documentCreation.createDocuments({
      persistIdentities: async () => {
        const inserted = await deps.writes.insertTree(
          { view: LIVE, actor: userActor(deps.userId) },
          {
            trees,
            ...(position ? { position } : {}),
          },
        );
        if (!inserted.ok) {
          refusal = inserted.error;
          return null;
        }
        landed = inserted.value.landed;
        folders = inserted.value.folders;
        return documents.map((document) => document.id as DocumentId);
      },
      initializeContent: (documentIds) =>
        deps.documentSync.installSeeds(
          documentIds.map((documentId) => ({
            documentId,
            state: bound.get(documentId)?.state ?? null,
          })),
        ),
    });
  } catch (error) {
    if (error instanceof NodeIdRefusedError) return Err({ code: "conflict" });
    throw error;
  }
  if (refusal) return Err(refusal);
  if (!created.created) return Ok({ kind: "replan" });
  runAfterDrizzleCommit(() => {
    const ids = documents.map((document) => document.id as DocumentId);
    if (ids.length <= 1) {
      if (ids[0]) void deps.documentSync.refreshDocumentProjection({ documentId: ids[0] });
      return;
    }
    void (async () => {
      await deps.documentSync.refreshDocumentProjection({ documentId: ids[0] as DocumentId });
      await deps.documentSync.documentDerivations.deriveBatch(ids.slice(1));
    })();
  });
  return Ok({
    kind: "copied",
    entries: entries(landed),
    folders,
  });
}

function toNewTree(
  roots: readonly PlannedCopyNode[],
  contents: ReadonlyMap<string, CopiedContent>,
): Result<
  {
    roots: NewNode[];
    contents: Map<string, CopiedContent>;
  },
  AdapterFault
> {
  const contentsById = new Map<string, CopiedContent>();
  const convert = (node: PlannedCopyNode): Result<NewNode, AdapterFault> => {
    if (node.kind === "folder") {
      const children: NewNode[] = [];
      for (const child of node.children) {
        const converted = convert(child);
        if (!converted.ok) return converted;
        children.push(converted.value);
      }
      return Ok({ kind: "folder", id: node.id, filename: node.name, children });
    }
    const { source } = node;
    const filename = renderFilename(node.name, node.extension);
    if (source.fileType !== null) {
      if (!source.storageUrl || !source.mimeType) {
        return Err({
          code: "io_error",
          message: `Copied binary ${source.path} has no stored object or MIME type`,
        });
      }
      return Ok({
        kind: "file",
        id: node.id,
        filename,
        blob: {
          storageKey: source.storageUrl,
          mime: source.mimeType,
          size: source.sizeBytes ?? 0,
        },
        hasPreview: source.hasPreview,
        ...(source.imageDimensions ? { imageDimensions: source.imageDimensions } : {}),
        ...(source.hasPreview && source.previewDimensions
          ? { previewDimensions: source.previewDimensions }
          : {}),
        metadata: { copiedFrom: { uri: source.uri, version: "live", revision: null } },
      });
    }
    const content = contents.get(source.documentId);
    if (!content) throw new Error(`No content was bound for ${source.path}`);
    contentsById.set(node.id, content);
    return Ok({
      kind: "document",
      id: node.id,
      filename,
      filetype: source.filetype,
      metadata: {
        ...(content.copiedFrom ? { copiedFrom: content.copiedFrom } : {}),
      },
    });
  };
  const converted: NewNode[] = [];
  for (const root of roots) {
    const node = convert(root);
    if (!node.ok) return node;
    converted.push(node.value);
  }
  return Ok({ roots: converted, contents: contentsById });
}

function entriesOf(
  nodes: readonly PlannedCopyNode[],
  landed: ReadonlyMap<string, string>,
): CopyCreatedEntry[] {
  return nodes.flatMap((node): CopyCreatedEntry[] =>
    node.kind === "folder"
      ? [
          ...(node.source.implicit
            ? []
            : [
                {
                  kind: "folder" as const,
                  id: node.id,
                  path: landed.get(node.id) ?? node.path,
                  name: node.name,
                  copiedFrom: node.source.folderId,
                },
              ]),
          ...entriesOf(node.children, landed),
        ]
      : [
          {
            kind: "file",
            id: node.id,
            path: landed.get(node.id) ?? node.path,
            name: renderFilename(node.name, node.extension),
            copiedFrom: node.source.documentId,
          },
        ],
  );
}

function flatten(nodes: readonly PlannedCopyNode[]): PlannedCopyNode[] {
  return nodes.flatMap((node) =>
    node.kind === "folder" ? [node, ...flatten(node.children)] : [node],
  );
}

function planLevel(
  deps: CopyTreeDeps,
  dir: readonly string[],
  sources: readonly CopySourceEntry[],
): PlannedCopyNode[] {
  const planned: PlannedCopyNode[] = [];
  for (const source of sources) {
    const extension = source.kind === "folder" ? "" : source.extension;
    const filename = renderFilename(source.name, extension);
    const path = [...dir, filename].join("/");
    if (source.kind === "folder") {
      planned.push({
        kind: "folder",
        source,
        id: source.copyId ?? crypto.randomUUID(),
        name: filename,
        path,
        uri: deps.folderUri(path),
        children: planLevel(deps, [...dir, filename], source.children),
      });
      continue;
    }
    planned.push({
      kind: "file",
      source,
      id: source.copyId ?? crypto.randomUUID(),
      name: source.name,
      extension,
      path,
      uri: deps.holderUri(path),
    });
  }
  return planned;
}
