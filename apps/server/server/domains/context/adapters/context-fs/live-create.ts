/**
 * ContextFS's live create (contract §6.3, §6.4): the document's `create` record, its first
 * text and its arrival in one command transaction. The record is made at the call, under
 * the list owner's write key, which also covers seeding the content. A live create never replaces or joins another document: beside one of its
 * name it makes a twin.
 */
import type { DocumentId } from "@meridian/contracts";
import { renderFilename } from "@meridian/contracts/protocol";
import { LIVE } from "@meridian/project-tree";
import { Err, Ok, type Result } from "../../../../shared/result.js";
import type {
  BoundWrite,
  DocumentCreationAggregate,
  DocumentSeedOrigin,
  MarkdownDocumentStore,
  SyncError,
} from "../../../collab/index.js";
import type { AdapterFault } from "../../ports/context-adapter.js";
import type { ContextWriteOptions } from "../../ports/context-port.js";
import type { CreateTarget } from "./create-target.js";
import { actorOf, type MadeFolder, type SourceTree } from "./tree-writes.js";

class DocumentCreationFault extends Error {
  constructor(readonly fault: AdapterFault) {
    super("message" in fault ? fault.message : fault.code);
  }
}

export interface LiveCreateDeps {
  tree: SourceTree;
  documentSync: Pick<MarkdownDocumentStore, "seedFromMarkdown">;
  documentCreation: DocumentCreationAggregate;
  syncFault(error: SyncError): AdapterFault;
}

export class LiveCreate {
  constructor(private readonly deps: LiveCreateDeps) {}

  async atomically(
    target: CreateTarget,
    content: BoundWrite | null,
    extra: { options?: ContextWriteOptions; into?: string } = {},
  ): Promise<
    Result<
      {
        documentId: string;
        record: string;
        folders: MadeFolder[];
        markdown: string;
        path: string;
      },
      AdapterFault
    >
  > {
    const { options } = extra;
    let refusal: AdapterFault | null = null;
    let createdId: string | null = null;
    let createdRecord: string | null = null;
    let createdFolders: MadeFolder[] = [];
    let createdPath = "";
    try {
      const created = await this.deps.documentCreation.createDocument({
        persistIdentity: async () => {
          const made = await this.deps.tree.create(
            { view: LIVE, actor: actorOf(options?.origin) },
            {
              dir: target.dir,
              filename: renderFilename(target.name, target.extension),
              kind: "document",
              filetype: target.filetype,
              ...(extra.into ? { into: extra.into } : {}),
              ...(options?.documentId ? { id: options.documentId } : {}),
              ...(options?.metadata ? { metadata: options.metadata } : {}),
            },
          );
          if (!made.ok) {
            refusal = made.error;
            return null;
          }
          createdId = made.value.id;
          createdRecord = made.value.record;
          createdFolders = made.value.folders;
          createdPath = made.value.path.join("/");
          return made.value.id as DocumentId;
        },
        initializeContent: async (documentId) => {
          if (!content) return "";
          const provenance = options?.origin;
          const origin: DocumentSeedOrigin =
            provenance?.type === "import"
              ? {
                  type: "import",
                  userId: provenance.userId,
                  source: provenance.source,
                  filename: provenance.filename,
                  sourceId: provenance.sourceId,
                }
              : { type: "system" };
          const seeded = await this.deps.documentSync.seedFromMarkdown(documentId, content, origin);
          if (!seeded.ok) throw new DocumentCreationFault(this.deps.syncFault(seeded.error));
          return content.markdown;
        },
      });
      const refused = refusal as AdapterFault | null;
      if (!created.created) {
        if (!refused) throw new Error("A create made no document and gave no reason");
        return Err(refused);
      }
      if (createdId === null || createdRecord === null)
        throw new Error("A created document reported no identity");
      return Ok({
        documentId: createdId,
        record: createdRecord,
        folders: createdFolders,
        markdown: created.value,
        path: createdPath,
      });
    } catch (error) {
      if (error instanceof DocumentCreationFault) return Err(error.fault);
      throw error;
    }
  }
}
