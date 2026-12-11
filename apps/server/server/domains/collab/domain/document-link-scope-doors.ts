import type { FileGrant } from "../../file-policy/index.js";
import type { EffectiveDocumentReader } from "../contracts.js";
import type { AgentEditRouter } from "./agent-edit-router.js";
import type { MarkdownDocumentEngine } from "./markdown-document.js";
import type { ModelEdits } from "./model-edit.js";
import type { DocumentLinkScopes } from "./ports/document-link-scope.js";

export function scopeMarkdownEngine(
  engine: MarkdownDocumentEngine,
  scopes: DocumentLinkScopes,
): MarkdownDocumentEngine {
  const by = (documentId: string) => ({ documentId });
  return {
    readRoom: engine.readRoom,
    readRooms: engine.readRooms,
    editMarkdownRoom: engine.editMarkdownRoom,
    readSourceText: engine.readSourceText,
    serializeVersionedDocument: (documentId, doc, view) =>
      scopes.within(by(documentId), () => engine.serializeVersionedDocument(documentId, doc, view)),
    readVersionedMarkdown: (documentId) =>
      scopes.within(by(documentId), () => engine.readVersionedMarkdown(documentId)),
    readForExport: (documentId, scope) =>
      typeof scope === "function"
        ? scopes.within(by(documentId), () => engine.readForExport(documentId, scope))
        : engine.readForExport(documentId, scope),
    readAsMarkdown: (documentId) =>
      scopes.within(by(documentId), () => engine.readAsMarkdown(documentId)),
    seedFromMarkdown: (documentId, content, origin) =>
      scopes.within(by(documentId), () => engine.seedFromMarkdown(documentId, content, origin)),
    writeDocument: (input) =>
      scopes.within(by(input.documentId), () => engine.writeDocument(input)),
    writeCreatedContent: (input) =>
      scopes.within(by(input.documentId), () => engine.writeCreatedContent(input)),
    mergeCodeText: (input) =>
      scopes.within(by(input.documentId), () => engine.mergeCodeText(input)),
    encodeSeed: engine.encodeSeed,
    installSeeds: engine.installSeeds,
  };
}

function requestScope(context: {
  grant: FileGrant;
  threadId?: string | undefined;
}): { projectId: string } | { threadId: string } {
  const projectId = context.grant.principal.agent?.projectId;
  if (projectId) return { projectId };
  if (context.threadId) return { threadId: context.threadId };
  throw new Error("A model edit runs in no thread and no agent's project");
}

function scopeModelCall<
  Context extends { grant: FileGrant; threadId?: string | undefined },
  Result,
>(scopes: DocumentLinkScopes, context: Context, call: () => Promise<Result>): Promise<Result> {
  return scopes.within(
    {
      ...requestScope(context),
      viewer: {
        accountId: context.grant.principal.accountId,
        ...(context.threadId ? { threadId: context.threadId } : {}),
      },
    },
    call,
  );
}

export function scopeAgentEdit(
  router: AgentEditRouter,
  scopes: DocumentLinkScopes,
): AgentEditRouter {
  return {
    read: (command, context) =>
      scopeModelCall(scopes, context, () => router.read(command, context)),
  };
}

export function scopeModelEditWrite(
  write: ModelEdits["write"],
  scopes: DocumentLinkScopes,
): ModelEdits["write"] {
  return (command, context) => scopeModelCall(scopes, context, () => write(command, context));
}

export function scopeEffectiveReader(
  access: Omit<EffectiveDocumentReader, "writeWorkCreatedContent">,
  scopes: DocumentLinkScopes,
  created: Pick<EffectiveDocumentReader, "writeWorkCreatedContent">,
): EffectiveDocumentReader {
  const by = (command: { documentId: string; threadId?: string | null }) => ({
    documentId: command.documentId,
    ...(command.threadId ? { viewer: { threadId: command.threadId } } : {}),
  });
  return {
    readEffectiveRevision: (command) =>
      scopes.within(by(command), () => access.readEffectiveRevision(command)),
    readStoredGrepTexts: access.readStoredGrepTexts,
    readStoredWordCounts: access.readStoredWordCounts,
    readStoredProperties: access.readStoredProperties,
    readListProperties: access.readListProperties,
    readCommentSummaries: access.readCommentSummaries,
    readDraftMarkdown: (command) =>
      scopes.within(by(command), () => access.readDraftMarkdown(command)),
    readEffectiveMarkdown: (command) =>
      scopes.within(by(command), () => access.readEffectiveMarkdown(command)),
    readEffectiveBlocks: (command) =>
      scopes.within(by(command), () => access.readEffectiveBlocks(command)),
    ...created,
    readEffectiveSearchBlocks: (command) =>
      scopes.within(by(command), () => access.readEffectiveSearchBlocks(command)),
    ...(access.readEffectiveSearchBlocksMany
      ? {
          readEffectiveSearchBlocksMany: (commands) => {
            const readMany = access.readEffectiveSearchBlocksMany;
            const first = commands[0];
            if (!first || !readMany) return Promise.resolve(new Map());
            return scopes.within(
              {
                documentId: first.documentId,
                documentIds: commands.map(({ documentId }) => documentId),
                ...(first.threadId ? { viewer: { threadId: first.threadId } } : {}),
              },
              () => readMany(commands),
            );
          },
        }
      : {}),
  };
}
