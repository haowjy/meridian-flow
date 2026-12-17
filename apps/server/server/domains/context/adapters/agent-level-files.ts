import { agentPackageOf, agentsFileOf, agentsRootOf } from "@meridian/contracts/agents";
import type { DocumentId } from "@meridian/contracts/runtime";
import { documents } from "@meridian/database/schema";
import { childrenOf, LIVE, pathOf, ROOT, segmentOf, userActor } from "@meridian/project-tree";
import { inArray } from "drizzle-orm";
import { chunks } from "../../../shared/chunks.js";
import {
  currentDrizzleDb,
  isInDrizzleTransaction,
  runInRootDrizzleReadSnapshot,
} from "../../../shared/drizzle-transaction.js";
import type { CollabDomain } from "../../collab/index.js";
import type { AgentLevelFiles, LevelFiles, PackageFolderTrash } from "../../packages/index.js";
import { createProjectContextDocumentStore } from "../context-document-store.js";
import type { ContextDocument } from "../ports/context-document-store.js";
import { type ApplyLevelFilesDeps, prepareLevelFiles } from "./apply-level-files.js";
import { levelTree } from "./level-tree.js";

const CACHED_TEXTS = 2000;

const ROOM_READ_BATCH_SIZE = 16;

export function createAgentLevelFiles(
  deps: ApplyLevelFilesDeps & {
    documentSync: Pick<CollabDomain, "hasBufferedLiveWrites">;
  },
): AgentLevelFiles & PackageFolderTrash {
  const texts = new Map<string, { version: bigint; text: string }>();

  async function versionsOf(ids: string[]): Promise<Map<string, bigint>> {
    if (ids.length === 0) return new Map();
    const rows = await currentDrizzleDb(deps.db)
      .select({ id: documents.id, seq: documents.contentSeq })
      .from(documents)
      .where(inArray(documents.id, ids as DocumentId[]));
    return new Map(rows.map((row) => [row.id, row.seq]));
  }

  async function storedText(
    documentId: DocumentId,
    version: bigint | undefined,
    populateCache: boolean,
  ) {
    const cacheable = version !== undefined && !deps.documentSync.hasBufferedLiveWrites(documentId);
    const cached = cacheable ? texts.get(documentId) : undefined;
    if (cached && cached.version === version) return cached.text;
    const text = await deps.documentSync.readWrittenText(documentId);
    if (populateCache && cacheable && !deps.documentSync.hasBufferedLiveWrites(documentId)) {
      texts.delete(documentId);
      texts.set(documentId, { version, text });
      if (texts.size > CACHED_TEXTS) texts.delete(texts.keys().next().value as string);
    }
    return text;
  }

  return {
    async deleteFolder({ level, userId, projectId, folder }) {
      const list =
        level === "project"
          ? { kind: "project" as const, projectId: projectId as string }
          : { kind: "account" as const, userId };
      const root = agentsRootOf(level).path;
      const segments = [root, ...folder.slice(0, -1).split("/")];
      const { result: deleteId } = await deps.treeLists.submit({
        lists: [list],
        make: ([{ writer }]) => {
          const view = writer.view(LIVE);
          let parent = ROOT;
          for (const segment of segments) {
            const node = childrenOf(view, parent).find(
              (node) => node.kind === "folder" && segmentOf(node) === segment,
            );
            if (!node) return;
            parent = node.id;
          }
          return writer.delete(LIVE, userActor(userId), parent).id;
        },
      });
      if (!deleteId) return;
      const removed = await deps.treeLists.read({
        lists: [list],
        view: ([{ writer }]) => {
          const view = writer.view(LIVE);
          const entry = view.trash.find(({ id }) => id === deleteId);
          if (!entry) return [folder];
          const prefix = `/${root}/`;
          const folders = new Set<string>([folder]);
          for (const id of [entry.node, ...entry.cascade]) {
            const node = view.nodes.get(id);
            if (node?.kind !== "folder") continue;
            const location = pathOf(view, node);
            if (!location.startsWith(prefix)) continue;
            const pkg = agentPackageOf(location.slice(prefix.length));
            if (pkg?.file === "") folders.add(pkg.folder);
          }
          return [...folders];
        },
      });
      return { deleteId, removed };
    },

    async restoreFolder({ level, userId, projectId, deleteId }) {
      const { result } = await deps.treeLists.submit({
        lists: [
          level === "project"
            ? { kind: "project", projectId: projectId as string }
            : { kind: "account", userId },
        ],
        make: ([{ writer }]) =>
          writer.view(LIVE).trash.some(({ id }) => id === deleteId) &&
          writer.restoreEntry(LIVE, userActor(userId), deleteId) !== "unknown",
      });
      return result;
    },

    prepareFiles: (input) => prepareLevelFiles(deps, input),

    read(input): Promise<LevelFiles> {
      const inWrite = isInDrizzleTransaction();
      const read = async () => {
        const files: Record<string, string> = {};
        const problems: Record<string, string> = {};
        const unwritten = new Set<string>();
        const documentIds = new Map<string, string>();
        const { level, projectId, userId } = input;
        if (level === "project" && !projectId)
          return { files, problems, directories: [], unwritten };
        const root = agentsRootOf(level);
        const store = createProjectContextDocumentStore(
          deps.db,
          projectId ?? "",
          root.scheme,
          userId,
        );
        const readable: { document: ContextDocument; path: string }[] = [];
        const { byPath, directoryIds } = await levelTree(store, root.path);
        for (const [path, group] of byPath) {
          const [only] = group;
          if (group.length > 1) problems[path] = `${group.length} documents answer to ${path}`;
          else if (only.fileType !== null) problems[path] = `${path} is a stored file, not text`;
          else if (only.filetype !== "source" && only.filetype !== "markdown")
            problems[path] = `${path} is not a Markdown or source document`;
          else readable.push({ document: only, path });
        }
        const versions = await versionsOf(readable.map(({ document }) => document.id));
        for (const group of chunks(readable, ROOM_READ_BATCH_SIZE)) {
          const batch = await Promise.all(
            group.map(async ({ document, path }) => ({
              path,
              documentId: document.id,
              version: versions.get(document.id),
              text: await storedText(
                document.id as DocumentId,
                versions.get(document.id),
                !inWrite,
              ),
            })),
          );
          for (const { path, documentId, text, version } of batch) {
            if (version === 0n && text === "" && agentsFileOf(path)) unwritten.add(path);
            // What the documents hold is untrusted: Mars reads only well-formed UTF-8 text.
            if (text.includes("\0") || Buffer.from(text).toString("utf8") !== text)
              problems[path] = `${path} isn't plain text: it holds a NUL byte or isn't valid UTF-8`;
            else {
              files[path] = text;
              documentIds.set(path, documentId);
            }
          }
        }
        return { files, problems, directories: [...directoryIds.keys()], unwritten, documentIds };
      };
      return inWrite ? read() : runInRootDrizzleReadSnapshot(deps.db, read);
    },
  };
}
