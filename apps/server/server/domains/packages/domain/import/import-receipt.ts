import type {
  ImportPackageResponse,
  UndoImportRequest,
  UndoImportResponse,
} from "@meridian/contracts/agents";
import type {
  AgentLevelFiles,
  ApplyFilesInput,
  FileChanges,
} from "../../ports/agent-level-files.js";
import type { AgentRevisionStore } from "../../ports/agent-revision-store.js";
import { sha256 } from "../helpers.js";
import { MANIFEST_PATH } from "../mars.js";
import { folderOf } from "../package-levels.js";
import { chosenImport, IMPORT_RECORD_PATH, readPackageImport } from "./import-record.js";
import { dependenciesOf, levelImports, reachableDependencies } from "./level-imports.js";
import { failImport, type ImportScope, type RunWrite } from "./write-import-level.js";

type Response = Extract<ImportPackageResponse, { ok: true }>;
type Inverse = { documentId: string } & ({ digest: string } | { base: string; target: string });
type Receipt = {
  response: Response;
  root: string;
  packages: { folder: string; at: string | null; save: string | null }[];
  inverse: Record<string, Inverse>;
};

const ownerOf = ({ level, projectId, userId }: ImportScope) =>
  level === "project" && projectId ? { projectId } : { userId };
const folderAt = (path: string) => path.slice(0, path.indexOf("/", "packages/".length) + 1);
const coordinateOf = ({ level, projectId, userId }: ImportScope, operationId: string) =>
  `import-receipt/${level}/${level === "project" ? projectId : userId}/${userId}/${operationId}`;

export function importReceipts(store: AgentRevisionStore, levelFiles: AgentLevelFiles) {
  async function read(scope: ImportScope, operationId: string) {
    const row = await store.readSourceAt(coordinateOf(scope, operationId));
    // This namespace is written only by keep(), never from uploaded packages.
    return row && (JSON.parse(row.files.receipt) as Receipt);
  }

  return {
    read,
    async keep(
      scope: ImportScope,
      operationId: string,
      response: Response,
      written: FileChanges,
      changes: ApplyFilesInput["files"],
      root: string,
    ): Promise<Response> {
      const inverse: Receipt["inverse"] = {};
      for (const [path, { outcome, documentId, text }] of Object.entries(written)) {
        if (!documentId || text === undefined) continue;
        if (outcome === "created") inverse[path] = { documentId, digest: sha256(text) };
        else if (outcome === "merged") {
          const prior = changes[path].base;
          if (prior !== undefined) inverse[path] = { documentId, base: text, target: prior };
        }
      }
      const saves = new Map(
        (await store.readSaved(ownerOf(scope))).map((row) => [row.folder, row]),
      );
      const changedFolders = new Set(Object.keys(inverse).map(folderAt));
      const packages = response.packages.flatMap(({ folder, outcome }) =>
        outcome.saveId || changedFolders.has(folder)
          ? [{ folder, at: saves.get(folder)?.id ?? null, save: outcome.saveId ?? null }]
          : [],
      );
      const reply = packages.length ? { ...response, undo: operationId } : response;
      const receipt: Receipt = { response: reply, root, packages, inverse };
      await store.keepSource(coordinateOf(scope, operationId), {
        receipt: JSON.stringify(receipt),
      });
      return reply;
    },
    async undo(
      userId: string,
      request: UndoImportRequest,
      runWrite: RunWrite,
      onSaved?: (
        userId: string,
        projectId: string | undefined,
        level: ImportScope["level"],
      ) => void,
    ): Promise<UndoImportResponse> {
      const { undo, ...target } = request;
      const scope = { ...target, userId };
      const owner = ownerOf(scope);
      const coordinate = `${coordinateOf(scope, undo)}/undone`;
      return runWrite(async () => {
        const [receipt, undone, live, saves] = await Promise.all([
          read(scope, undo),
          store.readSourceAt(coordinate),
          levelFiles.read(scope),
          store.readSaved(owner),
        ]);
        if (!receipt?.response.undo) return failImport("not-found", "Import receipt not found.");
        if (undone) return { ok: true, keptEdits: undone.files.keptEdits === "true" };

        const { held } = levelImports(scope.level, live);
        const retainedNames = new Set<string>();
        const rootImportPath = `${receipt.root}${IMPORT_RECORD_PATH}`;
        const rootInverse = receipt.inverse[rootImportPath];
        const prior =
          rootInverse && "target" in rootInverse
            ? readPackageImport({ [IMPORT_RECORD_PATH]: rootInverse.target }).record
            : undefined;
        const dependencies = (name: string) => {
          const entry = held.get(name);
          return entry ? Object.keys(dependenciesOf(entry.files)) : [];
        };
        for (const root of held.values()) {
          if (!chosenImport(root.record)) continue;
          if (folderOf(root.folderName) === receipt.root && rootInverse && !chosenImport(prior))
            continue;
          retainedNames.add(root.name);
          for (const name of reachableDependencies(root.name, dependencies))
            retainedNames.add(name);
        }
        const retainedFolders = new Set(
          [...held.values()]
            .filter(({ name }) => retainedNames.has(name))
            .map(({ folderName }) => folderOf(folderName)),
        );
        const owned = receipt.packages.filter(
          ({ folder }) => folder === receipt.root || !retainedFolders.has(folder),
        );
        const latest = new Map(saves.map((save) => [save.folder, save.id]));
        if (owned.some(({ folder, at }) => (latest.get(folder) ?? null) !== at))
          return failImport("later-save", "A later Save is already in use.");

        const ownedFolders = new Set(owned.map(({ folder }) => folder));
        const files: ApplyFilesInput["files"] = {};
        let keptEdits = false;
        for (const [path, inverse] of Object.entries(receipt.inverse)) {
          if (!ownedFolders.has(folderAt(path))) continue;
          const text = live.files[path];
          if (text === undefined) {
            keptEdits ||= Object.hasOwn(live.problems, path);
            continue;
          }
          if ("target" in inverse) files[path] = inverse;
          else if (sha256(text) === inverse.digest) {
            files[path] = { base: text, documentId: inverse.documentId };
          } else keptEdits = true;
        }
        // A draft left by Undo should still have the manifest needed to Save it.
        const drafts = new Set<string>();
        for (const path of [...Object.keys(live.files), ...Object.keys(live.problems)]) {
          const folder = folderAt(path);
          if (
            ownedFolders.has(folder) &&
            path !== folder + IMPORT_RECORD_PATH &&
            path !== folder + MANIFEST_PATH &&
            (!files[path] || files[path].target !== undefined)
          )
            drafts.add(folder);
        }
        for (const folder of drafts) delete files[folder + MANIFEST_PATH];
        keptEdits ||= drafts.size > 0;

        const prepared = await levelFiles.prepareFiles({ ...scope, files });
        const result = await prepared.applyFiles();
        keptEdits ||= Object.values(result).some(
          ({ outcome, clashes }) => outcome === "kept" || outcome === "skipped" || clashes > 0,
        );
        for (const { save } of owned) {
          if (!save) continue;
          const undone = await store.undoSave(owner, save, async () => {}, { allowFirst: true });
          if (!undone?.undone) throw new Error("The import receipt no longer holds its Save");
        }
        await store.keepSource(coordinate, { keptEdits: String(keptEdits) });
        onSaved?.(userId, scope.projectId, scope.level);
        return { ok: true, keptEdits };
      });
    },
  };
}
