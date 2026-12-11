import type { DocumentView } from "@meridian/agent-edit";
import {
  type AgentEditCodecFactory,
  cutRevision,
  isDocumentNotFoundError,
  type LoroDocument,
  observeCut,
} from "@meridian/agent-edit/integration";
import type { DraftId, LinkView } from "@meridian/contracts";
import { type DocumentRoom, loroRoomName } from "@meridian/contracts/protocol";
import type { DocumentId, ThreadId } from "@meridian/contracts/runtime";
import { encodeRoomVersion } from "@meridian/document-model";
import { settledAheads } from "@meridian/markup/links";
import { Ok, type Result } from "../../../shared/result.js";
import type {
  EffectiveBlocksRead,
  EffectiveDocumentReader,
  EffectiveReadVersion,
  SearchBlocksRead,
  SyncError,
} from "../contracts.js";
import { inView, readSearchBlocks, viewRevision } from "./document-revision.js";
import type { MarkdownDocumentEngine } from "./markdown-document.js";
import type { BlockText } from "./ports/block-text.js";
import type { DocumentLinkScopes } from "./ports/document-link-scope.js";

type EffectiveReadInput = {
  documentId: DocumentId;
  threadId?: ThreadId | null;
} & EffectiveReadVersion;

export function createEffectiveDocumentReader(input: {
  blockText: BlockText;
  documents: Pick<MarkdownDocumentEngine, "readRoom" | "readRooms" | "serializeVersionedDocument">;
  codec: AgentEditCodecFactory;
  view: DocumentView;
  links: DocumentLinkScopes;
}): Omit<EffectiveDocumentReader, "writeWorkCreatedContent"> {
  function viewOf(command: EffectiveReadInput): LinkView {
    return command.destination === "draft"
      ? { kind: "draft", draftId: command.draft }
      : { kind: "live" };
  }

  async function spelling(command: EffectiveReadInput, doc: LoroDocument) {
    const holder = { documentId: command.documentId, view: viewOf(command) };
    const blocks = doc.project().map((block) => block.node);
    await input.links.prepare({ holders: [holder], stored: blocks });
    return input.links.holder(holder);
  }

  async function readEffective<T>(
    command: EffectiveReadInput,
    read: (doc: LoroDocument, draft: string | null, room: DocumentRoom) => Promise<T>,
    draft: DraftId | null = command.destination === "draft" ? command.draft : null,
  ): Promise<Result<T, SyncError>> {
    const room: DocumentRoom = draft
      ? { kind: "fork", draftId: draft, documentId: command.documentId }
      : { kind: "live", documentId: command.documentId };
    return Ok(await input.documents.readRoom(room, (doc) => read(doc, draft, room)));
  }

  const versionOf = (doc: LoroDocument) => encodeRoomVersion(doc.docs.shownVersion());

  return {
    async readEffectiveRevision(command) {
      try {
        const result = await readEffective(command, async (doc, view) => {
          const scope = await spelling(command, doc);
          const blocks = doc.project().map((block) => block.node);
          return viewRevision(cutRevision({ version: versionOf(doc), blocks }, scope), view);
        });
        return result.ok ? result.value : null;
      } catch (cause) {
        if (isDocumentNotFoundError(cause)) return null;
        throw cause;
      }
    },
    readStoredGrepTexts: ({ documentIds, ...version }) =>
      input.blockText.grepTexts(documentIds, {
        draft: version.destination === "draft" ? version.draft : null,
      }),
    readStoredWordCounts: (documentIds) => input.blockText.wordCounts(documentIds),
    readStoredProperties: (documentIds) => input.blockText.properties(documentIds),
    readListProperties: (list) => input.blockText.listProperties(list),
    readCommentSummaries: (command) => input.blockText.commentSummaries(command),
    readDraftMarkdown: ({ documentId, draft }) =>
      readEffective(
        { documentId, destination: "live" },
        async (doc, view) =>
          inView(
            await input.documents.serializeVersionedDocument(documentId, doc, { kind: "live" }),
            view,
          ),
        draft,
      ),
    readEffectiveMarkdown(command) {
      return readEffective(command, async (doc, view) =>
        inView(
          await input.documents.serializeVersionedDocument(
            command.documentId,
            doc,
            viewOf(command),
          ),
          view,
        ),
      );
    },
    readEffectiveBlocks(command) {
      return readEffective(
        { documentId: command.documentId, destination: "live" },
        async (doc, view): Promise<EffectiveBlocksRead> => {
          const scope = await spelling(command, doc);
          const blocks = doc.project().map((block) => block.node);
          const version = versionOf(doc);
          return {
            content: blocks,
            version: view ? "draft" : "live",
            revision: viewRevision(cutRevision({ version, blocks }, scope), view),
            holderUri: scope.holder.uri,
            aheadSettlements: settledAheads(blocks, scope),
          };
        },
        command.destination === "draft" ? command.draft : null,
      );
    },
    readEffectiveSearchBlocks(command) {
      return readEffective(command, async (doc, view, room): Promise<SearchBlocksRead> => {
        const scope = await spelling(command, doc);
        return {
          ...inView(
            readSearchBlocks(
              input.view,
              doc,
              versionOf(doc),
              scope,
              input.codec,
              doc.codeFiletype !== null,
            ),
            view,
          ),
          observe: observeCut(doc, loroRoomName(room)),
        };
      });
    },
    async readEffectiveSearchBlocksMany(commands) {
      const out = new Map<DocumentId, Result<SearchBlocksRead, SyncError>>();
      if (commands.length === 0) return out;
      const entries = commands.map((command) => {
        const draft = command.destination === "draft" ? command.draft : null;
        const room: DocumentRoom = draft
          ? { kind: "fork", draftId: draft, documentId: command.documentId }
          : { kind: "live", documentId: command.documentId };
        return { command, draft, room, roomKey: loroRoomName(room) };
      });
      await input.links.prepare({
        holders: entries.map(({ command }) => ({
          documentId: command.documentId,
          view: viewOf(command),
        })),
      });
      await input.documents.readRooms(
        entries.map(({ room, command }) => ({
          room,
          ...(command.filetype !== undefined ? { filetype: command.filetype } : {}),
        })),
        async (docs) => {
          for (const { command, draft, roomKey } of entries) {
            const doc = docs.get(roomKey);
            if (!doc) continue;
            const scope = await spelling(command, doc);
            out.set(
              command.documentId,
              Ok({
                ...inView(
                  readSearchBlocks(
                    input.view,
                    doc,
                    versionOf(doc),
                    scope,
                    input.codec,
                    doc.codeFiletype !== null,
                  ),
                  draft,
                ),
                observe: observeCut(doc, roomKey),
              }),
            );
          }
        },
      );
      return out;
    },
  };
}
