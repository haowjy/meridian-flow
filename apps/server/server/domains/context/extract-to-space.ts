import { randomUUID } from "node:crypto";
import type { UserId } from "@meridian/contracts";
import { parseToolAddress, visibleMountedPath } from "@meridian/contracts/address";
import { validateContextEntryPath } from "@meridian/contracts/context-entry-validation";
import {
  type ExtractToSpaceRequest,
  type ExtractToSpaceResponse,
  sourceAddress,
} from "@meridian/contracts/protocol";
import type { Database } from "@meridian/database";
import { documentSuccessions } from "@meridian/database/schema";
import { LIVE, userActor } from "@meridian/project-tree";
import { sql } from "drizzle-orm";
import { readOwnerFate } from "../../shared/draft-owner.js";
import { currentDrizzleDb, runInDrizzleTransaction } from "../../shared/drizzle-transaction.js";
import { Err, Ok, type Result } from "../../shared/result.js";
import type { CollabDomain } from "../collab/index.js";
import { type FileAccess, isFileAccessDenied } from "../file-policy/index.js";
import type { ProjectRepository } from "../projects/index.js";
import { accessibleSpace, LIVE_TREE, type TreeListStore } from "../tree/index.js";
import { createContextFsCopyAdapter } from "./adapters/context-fs/copy-adapter.js";
import { createSourceTree } from "./adapters/context-fs/tree-writes.js";
import { createContextDocumentStore } from "./context-document-store.js";
import { type ContextCopyCommandDeps, createContextCopyCommand } from "./copy/copy-command.js";
import type { ContextError } from "./ports/context-port.js";
import type { createSpaceMounts } from "./space-mounts.js";

type Scope = { spaceId: string; userId: UserId };

class FailedExtraction extends Error {
  constructor(readonly fault: ContextError) {
    super("Space extraction failed");
  }
}

export function createExtractToSpace(deps: {
  db: Database;
  projects: Pick<ProjectRepository, "create">;
  tree: Pick<TreeListStore, "read" | "submit">;
  mounts: Pick<ReturnType<typeof createSpaceMounts>, "attach" | "list">;
  fileAccess: Pick<FileAccess, "authorize">;
  documentSync: CollabDomain;
  objectStore: ContextCopyCommandDeps["objectStore"];
  release: ContextCopyCommandDeps["release"];
}) {
  const { db, documentSync, tree } = deps;

  function spaceCopy(projectId: string, userId: UserId) {
    const list = { kind: "project" as const, projectId };
    const store = createContextDocumentStore(db, list);
    const copy = createContextFsCopyAdapter({
      store,
      userId,
      writes: createSourceTree({ store: tree, db, list }),
      documentCreation: documentSync,
      documentSync,
      holderUri: (path) => sourceAddress("space", path).normalized,
      folderUri: (path) => sourceAddress("space", path).normalized,
    });
    return { list, store, copy };
  }

  return async function extractToSpace(
    scope: Scope,
    input: ExtractToSpaceRequest,
  ): Promise<Result<ExtractToSpaceResponse, ContextError>> {
    const { spaceId, userId } = scope;
    const uri = input.folderPath;
    const address = parseToolAddress(uri);
    const path = address?.path ?? "";
    const validated = validateContextEntryPath(path);
    if (address?.mount.kind !== "space" || !path || !validated.ok || !visibleMountedPath(path)) {
      return Err({
        code: "invalid_operation",
        uri,
        message: "Choose a folder in the Space outside .meridian and .agents",
      });
    }
    const source = spaceCopy(spaceId, userId);
    const canExtract = async () => {
      if (!(await accessibleSpace(db, userId, spaceId))) return false;
      const grant = await deps.fileAccess.authorize(
        { accountId: userId },
        {
          kind: "container",
          mount: { kind: "space", mode: "draftable" },
          owner: { scope: "project", projectId: spaceId },
        },
        "command",
      );
      return !isFileAccessDenied(grant);
    };
    if (!(await canExtract())) return Err({ code: "permission_denied", uri });
    const folder = await source.store.resolveFolderAt(LIVE_TREE, path);
    if (folder.kind !== "found" || !folder.node) return Err({ code: "not_found", uri });
    const { id: folderId, name: folderName } = folder.node;
    const selection = { id: folderId, path, view: LIVE_TREE };
    const snapshot = await source.copy.snapshotSource(selection);
    if (!snapshot.ok || snapshot.value.kind !== "folder") return Err({ code: "not_found", uri });

    const targetId = randomUUID();
    const target = spaceCopy(targetId, userId);
    const mode = input.mode ?? "edit";
    const prepared = await createContextCopyCommand({
      ...deps,
      ownerFate: (owner, draftId) => readOwnerFate(db, { projectId: targetId, owner, draftId }),
    }).prepareCopy({
      commandTransaction: { run: (operation) => operation({ draft: null }) },
      sources: [
        {
          uri: address.normalized,
          path,
          copy: { snapshotSource: async () => snapshot },
          view: { kind: "live" },
          expected: { kind: "folder", nodeId: folderId },
          contentsOnly: true,
        },
      ],
      destination: {
        uri: "",
        copy: target.copy,
        scheme: "space",
        projectId: targetId,
        dir: [],
        workScopeId: null,
        draft: null,
      },
    });
    if (!prepared.ok) return prepared;
    try {
      return await runInDrizzleTransaction(
        db,
        {
          label: "space.extract",
          writeKeys: { accounts: [userId], projects: [spaceId, targetId] },
        },
        async () => {
          if (!(await canExtract())) return Err({ code: "permission_denied", uri });
          const [current, cut] = await Promise.all([
            source.store.resolveFolderAt(LIVE_TREE, path),
            source.copy.snapshotSource(selection),
          ]);
          // A new child in the source must not be sent to Trash without a copy.
          if (
            current.kind !== "found" ||
            current.node?.id !== folderId ||
            !cut.ok ||
            JSON.stringify(cut.value) !== JSON.stringify(snapshot.value)
          )
            return Err({ code: "conflict", uri });

          const project = await deps.projects.create({
            id: targetId,
            userId,
            title: input.title,
            template: "blank",
          });
          const copied = await prepared.value.write();
          if (!copied.ok) throw new FailedExtraction(copied.error);
          if (copied.value.settled?.length) throw new FailedExtraction({ code: "conflict", uri });
          const mounted = await deps.mounts.attach(scope, {
            targetSpaceId: targetId,
            alias: input.alias ?? (slug(project.name) || slug(folderName) || "space"),
            mode,
          });
          if (!mounted) throw new Error("The new Space could not be attached");
          const mount = (await deps.mounts.list(scope)).find(
            ({ nodeId }) => nodeId === mounted.nodeId,
          );
          if (!mount) throw new Error("The new Space mount is not visible");
          const successors = copied.value.entries.flatMap((entry) =>
            entry.kind === "file"
              ? [{ oldDocumentId: entry.copiedFrom, newDocumentId: entry.id }]
              : [],
          );
          if (successors.length)
            await currentDrizzleDb(db)
              .insert(documentSuccessions)
              .values(successors)
              .onConflictDoUpdate({
                target: documentSuccessions.oldDocumentId,
                set: { newDocumentId: sql`excluded.new_document_id`, createdAt: sql`now()` },
              });
          await tree.submit({
            lists: [source.list],
            make: ([{ writer }]) => writer.delete(LIVE, userActor(userId), folderId),
          });
          return Ok({
            targetSpace: { id: project.id, title: project.name },
            mount,
            extractedDocumentCount: successors.length,
          });
        },
      );
    } catch (error) {
      if (error instanceof FailedExtraction) return Err(error.fault);
      throw error;
    } finally {
      await prepared.value.release();
    }
  };
}

function slug(name: string): string {
  return name
    .normalize("NFKD")
    .toLowerCase()
    .replace(/\p{Mark}/gu, "")
    .replace(/[^\p{Letter}\p{Number}]+/gu, "-")
    .replace(/^-|-$/g, "");
}
