import {
  type AgentEditCodecFactory,
  type AgentEditRooms,
  createAgentEditCodecFactory,
  createEditCore,
  type DocumentEdits,
  type EditCoreOptions,
  type WriteOrdinals,
} from "@meridian/agent-edit/integration";
import type { DocumentId } from "@meridian/contracts/runtime";
import type { DocumentRooms } from "@meridian/document-model/rooms";
import { mdxCodec, verbatimCodec } from "@meridian/markup";
import { buildDocumentSchema } from "@meridian/prosemirror-schema";
import { restartsTransaction } from "../../../shared/drizzle-transaction.js";
import type { AgentCallContext, AgentEditCore } from "./agent-edit-cores.js";
import { scopeMarkdownEngine } from "./document-link-scope-doors.js";
import { createScopedDocumentLinks } from "./document-links-port.js";
import type { DocumentWriteHookRunner } from "./document-projection-refresher.js";
import { codeFiletypeOf } from "./document-schema-type.js";
import { createImportLinkBinder, createLinkBinder } from "./link-binding.js";
import { createMarkdownDocumentEngine } from "./markdown-document.js";
import type { AheadRefRegistrar, DocumentLinkScopes } from "./ports/document-link-scope.js";

type AgentEditObservability = Pick<
  EditCoreOptions,
  "onUnexpectedWriteError" | "onLinkSpliceFallback" | "onObservationFailed"
>;

export function createAgentEditRuntime<Tx>(input: {
  loro: {
    rooms: AgentEditRooms;
    ordinals: WriteOrdinals;
    documentEdits: DocumentEdits<AgentCallContext>;
    authorOfTurn(turnId: string): Promise<string | null>;
  };
  runDocumentWriteHook: DocumentWriteHookRunner;
  resolveDocumentFiletype(documentId: string): Promise<string | null>;
  observability: AgentEditObservability;
  links: DocumentLinkScopes;
  aheadRefs: AheadRefRegistrar;
  rooms: DocumentRooms<Tx>;
  roomFor: Parameters<typeof createMarkdownDocumentEngine<Tx>>[0]["roomFor"];
  transaction<T>(
    label: string,
    documentIds: DocumentId | readonly DocumentId[],
    work: (tx: Tx) => Promise<T>,
  ): Promise<T>;
}) {
  const schema = buildDocumentSchema();
  const markupCodec = mdxCodec({ schema });
  const codec = createAgentEditCodecFactory(markupCodec);
  const codecFor = async (documentId: DocumentId): Promise<AgentEditCodecFactory> => {
    const filetype = await codeFiletypeOf(input.resolveDocumentFiletype, documentId);
    return filetype === null
      ? codec
      : createAgentEditCodecFactory(verbatimCodec(markupCodec, schema, filetype));
  };
  const core: AgentEditCore = createEditCore<AgentCallContext>({
    rooms: input.loro.rooms,
    ordinals: input.loro.ordinals,
    schema,
    codec,
    codecFor,
    links: createScopedDocumentLinks({ scopes: input.links, registrar: input.aheadRefs }),
    documentEdits: input.loro.documentEdits,
    authorOfTurn: input.loro.authorOfTurn,
    rethrowError: restartsTransaction,
    ...input.observability,
  });
  const linkBinder = createLinkBinder({
    codec: markupCodec,
    schema,
    links: input.links,
    registrar: input.aheadRefs,
    resolveFiletype: input.resolveDocumentFiletype,
  });
  const markdownDocuments = scopeMarkdownEngine(
    createMarkdownDocumentEngine({
      schema,
      codec: markupCodec,
      exportCodec: mdxCodec({ schema, export: true }),
      links: input.links,
      rooms: input.rooms,
      roomFor: input.roomFor,
      bindMarkdown: linkBinder.bindMarkdown,
      transaction: input.transaction,
      afterWrite: input.runDocumentWriteHook,
      resolveFiletype: input.resolveDocumentFiletype,
    }),
    input.links,
  );
  const importBinder = createImportLinkBinder({ codec: markupCodec, schema, links: input.links });
  return {
    schema,
    codec,
    codecFor,
    linkBinder,
    importBinder,
    core,
    markdownDocuments,
    markupCodec,
  };
}
