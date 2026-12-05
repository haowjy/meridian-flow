import { renderFilename } from "@meridian/contracts/protocol";
import { writingCommentMetadata } from "@meridian/contracts/writing-comment-metadata";
import { compareCatalogSiblings } from "@meridian/project-tree";
import { Err, Ok, type Result } from "../../../../shared/result.js";
import type { EffectiveDocumentReader } from "../../../collab/index.js";
import { documentMetadataFacts, type ReadCommentRoom, type TreeView } from "../../../tree/index.js";
import { joinPath } from "../../context/paths.js";
import type { AdapterFault } from "../../ports/context-adapter.js";
import type {
  ContextCopyAdapter,
  CopySourceEntry,
  CopySourceFile,
  CopySourceFolder,
} from "../../ports/context-copy.js";
import type {
  ContextDocument,
  ContextDocumentStore,
  ContextFolder,
  ContextSubtree,
} from "../../ports/context-document-store.js";
import { type CopyTreeDeps, insertPlannedTrees, planCopyTree } from "./copy-tree.js";
import { DEFAULT_EDITABLE_FILETYPE } from "./create-target.js";

type ContextFsCopyDeps = CopyTreeDeps & {
  store: ContextDocumentStore;
  visiblePath?: (path: string) => boolean;
  documentSync: CopyTreeDeps["documentSync"] &
    Pick<EffectiveDocumentReader, "writeWorkCreatedContent"> & {
      readMarkdownRoom: ReadCommentRoom;
    };
};

export function createContextFsCopyAdapter(deps: ContextFsCopyDeps): ContextCopyAdapter {
  const { store, holderUri, folderUri } = deps;

  async function snapshotSource(source: {
    id: string;
    path: string;
    view: TreeView;
  }): Promise<Result<CopySourceEntry, AdapterFault>> {
    const clean = source.path.replace(/\/+$/, "");
    if (deps.visiblePath && !deps.visiblePath(clean)) return Err({ code: "not_found" });
    if (!clean) {
      return Err({
        code: "invalid_operation",
        message: "The source root cannot be copied; copy a file or a folder in it.",
      });
    }
    const subtree =
      source.view.kind === "live"
        ? await store.readSubtree(source.id)
        : await viewSubtree(store, source.view, source.id);
    if (!subtree) return Err({ code: "not_found" });
    if (deps.visiblePath) {
      const [folder, document] = await Promise.all([
        store.resolveFolderAt(source.view, clean),
        store.resolveDocumentAt(source.view, clean),
      ]);
      const current = subtree.root.kind === "folder" ? folder : document;
      if (current.kind !== "found" || current.node?.id !== source.id)
        return Err({ code: "not_found" });
    }
    const owned =
      (await store.ownedComments?.(
        source.view,
        (subtree.root.kind === "document" ? [subtree.root.document] : subtree.documents).map(
          ({ id }) => id,
        ),
        deps.documentSync.readMarkdownRoom,
      )) ?? [];
    const childrenOf = new Map<string, CopySourceFile[]>();
    const ownerOf = new Map<string, string>();
    for (const { ownerId, path, document } of owned) {
      const children = childrenOf.get(ownerId) ?? [];
      children.push({ ...fileSnapshot(path, document), commentOwnerId: ownerId });
      childrenOf.set(ownerId, children);
      ownerOf.set(document.id, ownerId);
    }
    const snapshotFile = (path: string, document: ContextDocument): CopySourceFile => ({
      ...fileSnapshot(path, document),
      ownedComments: childrenOf.get(document.id),
      commentOwnerId: ownerOf.get(document.id),
    });
    if (subtree.root.kind === "document") return Ok(snapshotFile(clean, subtree.root.document));
    const folders = new Map<string | null, ContextFolder[]>();
    for (const child of subtree.folders)
      folders.set(child.parentId, [...(folders.get(child.parentId) ?? []), child]);
    const documents = new Map<string | null, ContextDocument[]>();
    for (const child of subtree.documents)
      documents.set(child.folderId, [...(documents.get(child.folderId) ?? []), child]);
    const folderSnapshot = (path: string, folder: ContextFolder): CopySourceFolder => {
      const siblings = [
        ...(folders.get(folder.id) ?? []).map((child) => ({
          order: { kind: "folder" as const, name: child.name, rank: child.rank, entryId: child.id },
          folder: child,
        })),
        ...(documents.get(folder.id) ?? []).map((child) => ({
          order: {
            kind: "file" as const,
            name: renderFilename(child.name, child.extension),
            rank: child.rank,
            entryId: child.id,
          },
          document: child,
        })),
      ].sort((left, right) => compareCatalogSiblings(left.order, right.order));
      return {
        kind: "folder",
        path,
        uri: folderUri(path),
        folderId: folder.id,
        name: folder.name,
        children: siblings.map((sibling) =>
          "folder" in sibling
            ? folderSnapshot(joinPath(path, sibling.folder.segment), sibling.folder)
            : snapshotFile(joinPath(path, sibling.document.segment), sibling.document),
        ),
      };
    };
    return Ok(folderSnapshot(clean, subtree.root.folder));
  }

  function fileSnapshot(path: string, document: ContextDocument): CopySourceFile {
    const binary = document.fileType !== null;
    const writingComment = writingCommentMetadata(document.metadata);
    if (writingComment) delete writingComment.creatorUserId;
    return {
      kind: "file",
      path,
      uri: holderUri(path),
      documentId: document.id,
      name: document.name,
      extension: document.extension,
      filetype: document.filetype ?? DEFAULT_EDITABLE_FILETYPE,
      fileType: document.fileType,
      storageUrl: binary ? document.storageUrl : null,
      mimeType: binary ? document.mimeType : null,
      sizeBytes: binary ? document.sizeBytes : null,
      hasPreview: binary && document.hasPreview,
      metadata: documentMetadataFacts(document.metadata),
      writingComment: writingComment ?? undefined,
    };
  }

  return {
    snapshotSource,
    planCopy: async (input) => Ok(planCopyTree(deps, input)),
    copyInto: async (input) =>
      input.plan.dir.join("/") !== input.dir.join("/")
        ? Ok({ kind: "replan" })
        : insertPlannedTrees(
            deps,
            [input],
            input.position,
            input.draftId ? { draftId: input.draftId, documentSync: deps.documentSync } : undefined,
          ),
  };
}

async function viewSubtree(
  store: ContextDocumentStore,
  view: TreeView,
  id: string,
): Promise<ContextSubtree | null> {
  const tree = await store.listTree(view);
  const document = tree.documents.find((candidate) => candidate.id === id);
  if (document) return { root: { kind: "document", document }, folders: [], documents: [] };
  const root = tree.folders.find((candidate) => candidate.id === id);
  if (!root) return null;
  const inside = new Set([id]);
  for (let grew = true; grew; ) {
    grew = false;
    for (const folder of tree.folders)
      if (folder.parentId && inside.has(folder.parentId) && !inside.has(folder.id)) {
        inside.add(folder.id);
        grew = true;
      }
  }
  return {
    root: { kind: "folder", folder: root },
    folders: tree.folders.filter((folder) => folder.id !== id && inside.has(folder.id)),
    documents: tree.documents.filter((doc) => doc.folderId && inside.has(doc.folderId)),
  };
}
