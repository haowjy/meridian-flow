import { createHash } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import type { UserId } from "@meridian/contracts";
import { agentsRootOf } from "@meridian/contracts/agents";
import { fileKindOf, sourceAddress } from "@meridian/contracts/protocol";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { Database } from "@meridian/database";
import { LIVE, userActor } from "@meridian/project-tree";
import { isInDrizzleTransaction, requireWriteKeys } from "../../../shared/drizzle-transaction.js";
import { serializePackageMarkdown } from "../../../shared/package-markdown.js";
import type { CollabDomain } from "../../collab/index.js";
import type { ApplyFilesInput, FileChange, FileChanges } from "../../packages/index.js";
import { type TreeList, type TreeListStore, writeKeysForLists } from "../../tree/index.js";
import { createContextDocumentStore } from "../context-document-store.js";
import { type BoundTree, bindTree } from "../copy/bind-tree.js";
import type { CopySourceFile } from "../ports/context-copy.js";
import { type CopyTreeDeps, insertPlannedTrees, planCopyTree } from "./context-fs/copy-tree.js";
import { createSourceTree } from "./context-fs/tree-writes.js";
import { levelTree } from "./level-tree.js";

const DELETE_READ_BATCH_SIZE = 16;

export interface ApplyLevelFilesDeps {
  db: Database;
  documentSync: CopyTreeDeps["documentSync"] &
    CopyTreeDeps["documentCreation"] &
    Pick<CollabDomain, "importBinder" | "encodeSeed" | "mergeWrittenText" | "readWrittenText">;
  treeLists: Pick<TreeListStore, "read" | "submit">;
}

export async function prepareLevelFiles(
  deps: ApplyLevelFilesDeps,
  input: ApplyFilesInput,
): Promise<{ applyFiles(): Promise<FileChanges> }> {
  const { db, documentSync, treeLists } = deps;
  const { userId, projectId, level } = input;
  if (level === "project" && !projectId) throw new Error("Agent files need a project");
  const root = agentsRootOf(level);
  const list: TreeList =
    projectId && level === "project" ? { kind: "project", projectId } : { kind: "account", userId };
  const store = createContextDocumentStore(db, list);
  const writes = createSourceTree({ db, list, store: treeLists });
  const holderUri = (path: string) => sourceAddress(root.scheme, path).normalized;
  const copy: CopyTreeDeps = {
    writes,
    documentSync,
    documentCreation: documentSync,
    userId,
    holderUri,
    folderUri: holderUri,
  };
  const origin = { type: "user" as const, actorUserId: userId as UserId };
  const edits = Object.entries(input.files).map(([path, edit]) => ({ path, ...edit }));
  const restores = Object.entries(input.restoreDeletes ?? {});
  const creates = edits.flatMap((entry) =>
    entry.base === undefined && entry.target !== undefined
      ? [{ ...entry, target: entry.target }]
      : [],
  );
  const bound: BoundTree[] = [];
  const targets = new Map<string, string>();
  const written = new Map<string, string>();
  if (creates.length > 0) {
    if (isInDrizzleTransaction())
      throw new Error("New Agent files must be prepared outside the transaction");
    const paths = await levelTree(store, root.path);
    const groups = new Map<string, CopySourceFile[]>();
    for (const { path, target } of creates) {
      const address = sourceAddress(root.scheme, `${root.path}/${path}`);
      if (paths.classify(path).kind !== "absent") continue;
      const filename = fileKindOf({ address, arrival: "typed" });
      if (!filename.ok) throw new Error(filename.error.message);
      const dir = address.path.slice(0, address.path.lastIndexOf("/"));
      const file: CopySourceFile = {
        kind: "file",
        path,
        uri: address.normalized,
        documentId: path,
        name: filename.value.name,
        filetype: filename.value.filetype,
        fileType: null,
        storageUrl: null,
        mimeType: null,
        sizeBytes: null,
        hasPreview: false,
      };
      const group = groups.get(dir);
      if (group) group.push(file);
      else groups.set(dir, [file]);
      targets.set(path, target);
    }
    const plans = [...groups].map(([dir, roots]) =>
      planCopyTree(copy, { dir: dir.split("/"), roots }),
    );
    const plannedTargets = new Map(
      plans.flatMap(({ documents }) =>
        documents.flatMap((file) => [
          [file.source.uri, file.id as DocumentId] as const,
          [file.uri, file.id as DocumentId] as const,
        ]),
      ),
    );
    const planned = new Set(plannedTargets.values());
    let lastYield = performance.now();
    for (const plan of plans) {
      bound.push(
        await bindTree(plan, async (file) => {
          const markdown = targets.get(file.source.path) as string;
          const filetype = file.source.filetype;
          const id = file.id as DocumentId;
          const content =
            filetype === "source"
              ? documentSync.importBinder.bindPlannedCode(id, filetype, markdown)
              : (
                  await documentSync.importBinder.bindPlannedMarkdown({
                    markdown,
                    holder: { documentId: id, uri: file.uri, projectId: projectId ?? "", filetype },
                    accountId: userId,
                    planned,
                    plannedTargets,
                    keepWrittenDestinations: true,
                  })
                ).content;
          written.set(
            file.source.path,
            content.schemaType === "code" ? markdown : serializePackageMarkdown(content.blocks),
          );
          return { state: documentSync.encodeSeed(content, { type: "system" }) };
        }),
      );
      if (performance.now() - lastYield >= 12) {
        await delay(0);
        lastYield = performance.now();
      }
    }
  }

  return {
    async applyFiles() {
      requireWriteKeys(writeKeysForLists([list]));
      const paths = await levelTree(store, root.path);
      const results = new Map<string, FileChange>();
      const vacant = new Set<string>();
      const deleted = new Set<string>();
      const pruned = new Map<string, string>();
      const deleteChecks: Array<{
        path: string;
        documentId: DocumentId;
        base?: string;
        digest?: string;
      }> = [];
      for (const { path, base, target, deleteDigest, documentId: expected } of edits) {
        const found = paths.classify(path);
        if (found.kind === "obstructed") {
          results.set(path, { outcome: "skipped", clashes: 1 });
        } else if (found.kind === "absent") {
          if (base === undefined && target !== undefined && written.has(path)) vacant.add(path);
          results.set(path, { outcome: "kept", clashes: 0 });
        } else {
          const documentId = found.document.id as DocumentId;
          if (
            (base === undefined && deleteDigest === undefined) ||
            (expected && expected !== documentId)
          ) {
            results.set(path, { outcome: "kept", documentId, clashes: 0 });
          } else if (target === undefined) {
            deleteChecks.push({ path, documentId, base, digest: deleteDigest });
          } else {
            const merged = await documentSync.mergeWrittenText({
              documentId,
              base: base as string,
              target,
              origin,
            });
            if (!merged.ok) throw new Error(`Cannot merge a package file: ${merged.error.code}`);
            results.set(path, {
              before: merged.value.before,
              text: merged.value.text,
              clashes: merged.value.clashes,
              documentId,
              outcome: merged.value.changed ? "merged" : "unchanged",
            });
          }
        }
      }
      for (let i = 0; i < deleteChecks.length; i += DELETE_READ_BATCH_SIZE) {
        const batch = deleteChecks.slice(i, i + DELETE_READ_BATCH_SIZE);
        const texts = await Promise.all(
          batch.map(({ documentId }) => documentSync.readWrittenText(documentId)),
        );
        for (let j = 0; j < batch.length; j++) {
          const { path, documentId, base, digest } = batch[j];
          const live = texts[j];
          if (
            live !== null &&
            live !== undefined &&
            (digest ? createHash("sha256").update(live).digest("hex") === digest : live === base)
          ) {
            deleted.add(documentId);
            results.set(path, { outcome: "deleted", documentId, clashes: 0 });
          } else {
            results.set(path, { outcome: "kept", documentId, text: live, clashes: 0 });
          }
        }
      }

      for (const { path, keepWithFolder } of edits) {
        const result = results.get(path);
        if (!keepWithFolder || result?.outcome !== "deleted" || !result.documentId) continue;
        const prefix = path.slice(0, path.lastIndexOf("/") + 1);
        const survives = [...paths.byPath].some(
          ([other, docs]) =>
            other !== path && other.startsWith(prefix) && docs.some(({ id }) => !deleted.has(id)),
        );
        if (!survives) continue;
        deleted.delete(result.documentId);
        results.set(path, { ...result, outcome: "kept" });
      }

      // These plans contain only file roots; dropping a root here never needs to rebind another file.
      const trees = bound.flatMap(({ plan, contents }) => {
        const documents = plan.documents.filter(({ source }) => vacant.has(source.path));
        return documents.length
          ? [{ plan: { ...plan, roots: documents, documents }, contents }]
          : [];
      });
      if (trees.length > 0) {
        const inserted = await insertPlannedTrees(copy, trees);
        if (!inserted.ok || inserted.value.kind !== "copied")
          throw new Error("Could not insert prepared Agent files");
        const landed = new Map(inserted.value.entries.map(({ id, path }) => [id, path]));
        for (const { plan } of trees) {
          for (const { id, source } of plan.documents) {
            const actual = landed.get(id);
            if (actual !== `${root.path}/${source.path}`)
              throw new Error(`Package file landed at another path: ${source.path}`);
            results.set(source.path, {
              outcome: "created",
              documentId: id,
              text: written.get(source.path),
              clashes: 0,
            });
          }
        }
      }
      if (
        deleted.size > 0 ||
        restores.length > 0 ||
        (!input.keepFolders && (input.pruneFolders?.length ?? 0) > 0)
      ) {
        const { result: records } = await treeLists.submit({
          lists: [list],
          reconcilePackageFiles: true,
          make: ([{ writer }]) => {
            if (restores.length > 0) {
              const trash = new Set(writer.view(LIVE).trash.map(({ id }) => id));
              for (const [path, deleteId] of restores) {
                const restored =
                  paths.classify(path).kind === "absent" &&
                  trash.has(deleteId) &&
                  writer.restoreEntry(LIVE, userActor(userId), deleteId) !== "unknown";
                results.set(path, { outcome: restored ? "restored" : "kept", clashes: 0 });
              }
            }
            if (!input.keepFolders) {
              // A folder whose files this apply deleted goes too once nothing else is in it.
              // Ancestors come first, so a removed folder takes its emptied subfolders with it.
              const emptied = new Set(input.pruneFolders);
              for (const [path, { outcome }] of results) {
                if (outcome !== "deleted") continue;
                for (
                  let end = path.lastIndexOf("/");
                  end > 0;
                  end = path.lastIndexOf("/", end - 1)
                ) {
                  emptied.add(path.slice(0, end));
                }
              }
              for (const folder of [...emptied].sort((a, b) => a.length - b.length)) {
                if ([...pruned.keys()].some((ancestor) => folder.startsWith(`${ancestor}/`)))
                  continue;
                const id = paths.directoryIds.get(folder);
                if (!id) continue;
                const prefix = `${folder}/`;
                const documents = [...paths.byPath].flatMap(([path, documents]) =>
                  path.startsWith(prefix) ? documents : [],
                );
                if (documents.some(({ id }) => !deleted.has(id))) continue;
                if (
                  [...results].some(
                    ([path, result]) =>
                      (path === folder || path.startsWith(prefix)) &&
                      (result.outcome === "created" || result.outcome === "restored"),
                  )
                )
                  continue;
                for (const document of documents) deleted.delete(document.id);
                deleted.add(id);
                pruned.set(folder, id);
              }
            }
            return deleted.size > 0 ? writer.deleteAll(LIVE, userActor(userId), [...deleted]) : [];
          },
        });
        const deleteIds = new Map(records.map(({ node, id }) => [node, id]));
        for (const [folder, id] of pruned) {
          const deleteId = deleteIds.get(id);
          if (deleteId) results.set(folder, { outcome: "deleted", clashes: 0, deleteId });
        }
        for (const result of results.values()) {
          if (result.outcome === "deleted" && result.documentId)
            result.deleteId = deleteIds.get(result.documentId);
        }
      }
      return Object.fromEntries(results);
    },
  };
}
