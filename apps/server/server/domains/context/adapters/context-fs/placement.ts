import type { DocumentId, DraftId, ThreadId, UserId } from "@meridian/contracts";
import { mountMode } from "@meridian/contracts/address";
import {
  addressLeaves,
  classifyFiletype,
  readSegment,
  sourceMount,
} from "@meridian/contracts/protocol";
import { LIVE } from "@meridian/project-tree";
import { Ok, type Result } from "../../../../shared/result.js";
import { DocumentSyncError, type MarkdownDocumentStore } from "../../../collab/index.js";
import { LIVE_TREE, type TreeView } from "../../../tree/index.js";
import { seedOriginOf, syncFault } from "../../context/collab-document-sync.js";
import { splitPath } from "../../context/paths.js";
import type { ResultAwareCommandExecutor } from "../../context/result-aware-command-executor.js";
import type {
  AdapterFault,
  ContextEnsureTrackedOptions,
  ContextWriteBinaryAdapterOptions,
} from "../../ports/context-adapter.js";
import type {
  ContextScheme,
  ContextWriteOptions,
  WriteProvenance,
} from "../../ports/context-port.js";
import { type CreateTarget, resolveBinaryTarget, resolveCreateTarget } from "./create-target.js";
import { actorOf, type SourceTree, type TreeWriteTarget, viewOfDraft } from "./tree-writes.js";

export interface DraftPlacement {
  draftId: DraftId;
  threadId: ThreadId;
  userId: UserId;
}

export type ContextPlacement = { kind: "live" } | ({ kind: "draft" } & DraftPlacement);

export function createPlacement(
  placement: ContextPlacement,
  deps: {
    tree: SourceTree;
    executor: ResultAwareCommandExecutor<AdapterFault>;
    documentSync: Pick<MarkdownDocumentStore, "bindMarkdown" | "writeCreatedContent">;
    scheme: ContextScheme;
  },
) {
  const { tree, executor, documentSync, scheme } = deps;
  const draftOwner = placement.kind === "draft" ? placement : undefined;
  const mount = sourceMount(scheme);
  const draftsAt = (path: string) => mountMode({ mount, path }) === "draftable";

  function run<T>(
    path: string,
    origin: WriteProvenance | undefined,
    operation: (target: TreeWriteTarget, view: TreeView) => Promise<Result<T, AdapterFault>>,
  ): Promise<Result<T, AdapterFault>> {
    const actor = actorOf(origin);
    return placement.kind === "draft" && draftsAt(path)
      ? executor.runInDraft(placement, ({ id }) =>
          operation({ view: viewOfDraft(id), actor }, { kind: "draft", draftId: id }),
        )
      : executor.run(() => operation({ view: LIVE, actor }, LIVE_TREE));
  }

  function createTracked(
    target: TreeWriteTarget,
    at: CreateTarget,
    options?: ContextWriteOptions,
    into?: string,
  ) {
    return tree.create(target, {
      dir: at.dir,
      filename: at.name,
      kind: "document",
      filetype: at.filetype,
      ...(into ? { into } : {}),
      ...(options?.documentId ? { id: options.documentId } : {}),
      ...(options?.metadata ? { metadata: options.metadata } : {}),
    });
  }

  return {
    draftOwner,
    readView(version: "draft" | "live" | undefined, path = ""): TreeView {
      return version !== "live" && draftOwner && draftsAt(path)
        ? { kind: "draft", draftId: draftOwner.draftId }
        : LIVE_TREE;
    },
    run,
    createTrackedDocument(path: string, markdown: string, options?: ContextWriteOptions) {
      return run(path, options?.origin, async (target, view) => {
        const at = resolveCreateTarget(scheme, path);
        if (!at.ok) return at;
        const created = await createTracked(target, at.value, options);
        if (!created.ok) return created;
        const documentId = created.value.id as DocumentId;
        if (markdown.length) {
          const content = await documentSync.bindMarkdown({
            holder: { documentId },
            markdown,
            view,
          });
          try {
            await documentSync.writeCreatedContent({
              documentId,
              content,
              origin: seedOriginOf(options?.origin),
              view,
            });
          } catch (error) {
            if (error instanceof DocumentSyncError)
              return { ok: false, error: syncFault(error.syncError) };
            throw error;
          }
        }
        return Ok({ documentId, path: created.value.path.join("/") });
      });
    },
    ensureTracked(path: string, options?: ContextEnsureTrackedOptions) {
      return run<{ documentId: string; created: boolean; path: string }>(
        path,
        options?.origin,
        async (target, view) => {
          const arrival = options?.arrival ?? "typed";
          const { dir, filename } = splitPath(path);
          const newFiletype = () => {
            const fresh = resolveCreateTarget(scheme, path, arrival);
            return fresh.ok ? fresh.value.filetype : undefined;
          };
          // The node already at the address keeps its kind and name; only a new one asks
          // `fileKindOf`. A typed name also finds its chapter (`Makefile` stays the file there).
          for (const leaf of filename ? addressLeaves(filename, arrival !== "typed") : []) {
            const existing = await tree.find(target, dir, leaf, options?.into);
            if (!existing || existing.kind === "folder") continue;
            // A program's new file merges by name only into a document of its kind; beside a
            // document of another kind it is a second file, and the two are twins. A `~id`
            // address names its node.
            if (
              existing.kind === "document" &&
              (!options?.mergeSameKind ||
                readSegment(leaf).suffix !== undefined ||
                schemaOf(existing.filetype) === schemaOf(newFiletype()))
            )
              return Ok({ documentId: existing.id, path: existing.path, created: false });
            break;
          }
          const resolved = resolveCreateTarget(scheme, path, arrival);
          if (!resolved.ok) return resolved;
          const created = await createTracked(target, resolved.value, options, options?.into);
          if (!created.ok) return created;
          const { id: documentId, record, folders } = created.value;
          const landed = created.value.path.join("/");
          await options?.recordCreate?.({
            documentId: documentId as DocumentId,
            record,
            folders,
            ...(view.kind === "draft" ? { draftId: view.draftId } : {}),
            path: landed,
          });
          return Ok({ documentId, path: landed, created: true });
        },
      );
    },
    writeBinary(path: string, options: ContextWriteBinaryAdapterOptions) {
      return run(path, options.origin, async (target, view) => {
        const resolved = resolveBinaryTarget(path);
        if (!resolved.ok) return resolved;
        const { dir, name } = resolved.value;
        const blob = {
          storageKey: options.storageUrl,
          mime: options.mimeType,
          size: options.sizeBytes,
          ...(options.hasPreview ? { hasPreview: true } : {}),
          ...(options.imageDimensions ? { imageDimensions: options.imageDimensions } : {}),
          ...(options.hasPreview && options.previewDimensions
            ? { previewDimensions: options.previewDimensions }
            : {}),
        };
        const sameName =
          !options.documentId && options.mergeSameKind ? await tree.find(target, dir, name) : null;
        const replacing = options.documentId ?? (sameName?.kind === "file" ? sameName.id : null);
        const replaced = replacing ? await tree.replace(target, replacing, blob) : Ok(null);
        if (!replaced.ok) return replaced;
        const draft = view.kind === "draft" ? { draftId: view.draftId } : {};
        if (replaced.value) {
          const { id, record, path: landed } = replaced.value;
          await options.recordWrite?.({
            op: "replace",
            documentId: id as DocumentId,
            record,
            folders: [],
            ...draft,
            path: landed,
          });
          return Ok({ documentId: id, path: landed, placement: view.kind });
        }
        const created = await tree.create(target, {
          dir,
          filename: name,
          kind: "file",
          blob,
          ...(options.documentId ? { id: options.documentId } : {}),
          ...(options.metadata ? { metadata: options.metadata } : {}),
        });
        if (!created.ok) return created;
        const { id, record, folders } = created.value;
        const landed = created.value.path.join("/");
        await options.recordWrite?.({
          op: "create",
          documentId: id as DocumentId,
          record,
          folders,
          ...draft,
          path: landed,
        });
        return Ok({ documentId: id, path: landed, placement: view.kind });
      });
    },
  };
}

function schemaOf(filetype: string | undefined) {
  const classification = classifyFiletype(filetype);
  return classification.kind === "tracked" ? classification.schemaType : null;
}

export type CreatePlacement = ReturnType<typeof createPlacement>;
