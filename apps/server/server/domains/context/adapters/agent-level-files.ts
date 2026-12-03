import { agentsFileOf } from "@meridian/contracts/agents";
import type { DocumentId } from "@meridian/contracts/runtime";
import { documents } from "@meridian/database/schema";
import { inArray } from "drizzle-orm";
import {
  assertOutsideCommandTransaction,
  currentDrizzleDb,
  runInRootDrizzleReadSnapshot,
} from "../../../shared/drizzle-transaction.js";
import type { DocumentLinkScopes } from "../../collab/index.js";
import type { AgentLevelFiles, LevelFiles } from "../../packages/index.js";
import type { ContextDocument } from "../ports/context-document-store.js";
import { type ApplyLevelFilesDeps, prepareLevelFiles } from "./apply-level-files.js";
import { type Candidate, candidatesOf } from "./level-file-candidates.js";

const CACHED_TEXTS = 2000;

export function createAgentLevelFiles(
  deps: ApplyLevelFilesDeps & { links: Pick<DocumentLinkScopes, "within"> },
): AgentLevelFiles {
  const texts = new Map<string, { version: bigint; text: string }>();

  async function versionsOf(ids: string[]): Promise<Map<string, bigint>> {
    if (ids.length === 0) return new Map();
    const rows = await currentDrizzleDb(deps.db)
      .select({ id: documents.id, seq: documents.contentSeq })
      .from(documents)
      .where(inArray(documents.id, ids as DocumentId[]));
    return new Map(rows.map((row) => [row.id, row.seq]));
  }

  async function storedText(document: ContextDocument, version: bigint | undefined) {
    const cached = texts.get(document.id);
    if (cached && version !== undefined && cached.version === version) return cached.text;
    const read = await deps.documentSync.readAsMarkdown(document.id);
    const text = read.ok ? read.value : "";
    if (version !== undefined) {
      texts.delete(document.id);
      texts.set(document.id, { version, text });
      if (texts.size > CACHED_TEXTS) texts.delete(texts.keys().next().value as string);
    }
    return text;
  }

  return {
    prepareFiles: async (input) => prepareLevelFiles(deps, input),

    read(input): Promise<LevelFiles> {
      assertOutsideCommandTransaction("An Agent files read");
      return runInRootDrizzleReadSnapshot(deps.db, async () => {
        const files: Record<string, string> = {};
        const problems: Record<string, string> = {};
        const unwritten = new Set<string>();
        const readable: Candidate[] = [];
        for (const [path, group] of await candidatesOf(deps.db, input)) {
          const [only] = group;
          if (group.length > 1) problems[path] = `${group.length} documents answer to ${path}`;
          else if (only.document.fileType !== null)
            problems[path] = `${path} is a stored file, not text`;
          else if (only.document.filetype !== "source")
            problems[path] = `${path} is a prose document; package files are plain text`;
          else readable.push(only);
        }
        const versions = await versionsOf(readable.map((candidate) => candidate.document.id));
        const readAll = async () => {
          for (const { document, path } of readable) {
            const version = versions.get(document.id);
            const text = await storedText(document, version);
            if (version === 0n && text === "" && agentsFileOf(path)) unwritten.add(path);
            // What the documents hold is untrusted: Mars reads only well-formed UTF-8 text.
            if (text.includes("\0") || Buffer.from(text).toString("utf8") !== text)
              problems[path] = `${path} isn't plain text: it holds a NUL byte or isn't valid UTF-8`;
            else files[path] = text;
          }
        };
        if (input.projectId)
          await deps.links.within(
            { projectId: input.projectId, viewer: { accountId: input.userId } },
            readAll,
          );
        else await readAll();
        return { files, problems, unwritten };
      });
    },
  };
}
