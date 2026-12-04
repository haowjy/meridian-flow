import { createHash } from "node:crypto";
import { countWords } from "@meridian/agent-edit/diff";
import type { AgentEditCodecFactory } from "@meridian/agent-edit/integration";
import { classifyDocumentKind } from "@meridian/contracts";
import type { DocumentId } from "@meridian/contracts/runtime";
import { encodeRoomVersion } from "@meridian/document-model";
import { UNSCOPED_DOCUMENT_LINKS } from "@meridian/markup";
import { parseCommentMarkdown } from "@meridian/markup/comments";
import { walkLinkOccurrences } from "@meridian/markup/links";
import type { StoredLinkOccurrence } from "@meridian/markup/stored-links";
import { createKeyedCoalescer } from "../../../shared/keyed-coalescer.js";
import { type DocumentLinkRow, deriveDocumentLinkRows } from "./document-link-rows.js";
import { grepBlocksOf } from "./grep-blocks.js";
import type {
  DerivedBlock,
  DerivedComment,
  DocumentDerivationCut,
  DocumentDerivationOutputs,
  DocumentDerivationResult,
  DocumentDerivationService,
  DocumentDerivationStore,
} from "./ports/document-derivations.js";

export type ReadCut = (cut: DocumentDerivationCut) => Promise<CutRead>;

export type CutRead = {
  blocks: DerivedBlock[];
  wordCount: number;
  links: StoredLinkOccurrence[];
  comment: DerivedComment | null;
};

export function createDocumentDerivationService(input: {
  store: DocumentDerivationStore;
  readCut: ReadCut;
  outsideTransaction<T>(operation: () => T): T;
  deferred(documentId: DocumentId): void;
  failed(documentId: DocumentId, cause: unknown): void;
}): DocumentDerivationService {
  let sweepCursor: DocumentId | undefined;
  let aheadCursor: string | undefined;

  const derive = async (documentId: DocumentId, at?: Date) => {
    const result = await deriveDocument(input, documentId, at);
    if (result.status === "deferred") input.deferred(documentId);
    return result;
  };

  const scheduled = createKeyedCoalescer<DocumentId>({
    debounceMs: 2000,
    maxMs: 10000,
    outsideTransaction: input.outsideTransaction,
    run: async (documentId) => {
      if ((await input.store.stale({ only: documentId, limit: 1 })).length)
        await derive(documentId);
    },
    onError: input.failed,
  });

  async function recover(ids: DocumentId[]): Promise<void> {
    for (const id of ids) {
      try {
        await derive(id);
      } catch (cause) {
        input.failed(id, cause);
      }
    }
  }

  return {
    derive,
    schedule: scheduled.schedule,
    sweep() {
      return input.outsideTransaction(async () => {
        const ids = await input.store.stale({ after: sweepCursor, limit: 100 });
        sweepCursor = ids.length === 100 ? ids.at(-1) : undefined;
        await recover(ids);
        aheadCursor = (await input.store.recoverAheads(aheadCursor)).next ?? undefined;
        return ids.length;
      });
    },
    async stop() {
      await scheduled.stop();
    },
  };
}

async function deriveDocument(
  input: { store: DocumentDerivationStore; readCut: ReadCut },
  documentId: DocumentId,
  at = new Date(),
): Promise<DocumentDerivationResult> {
  for (let attempt = 0; attempt < 3; attempt++) {
    const cut = await input.store.capture(documentId);
    if (!cut) return { status: "missing" };
    try {
      const version = encodeRoomVersion(cut.doc.docs.version());
      const outputs = await deriveDocumentOutputs(cut, input.readCut);
      if (await input.store.certify(cut, outputs, at)) {
        if (outputs.links.some((row) => row.aheadId)) await input.store.registerAheads(documentId);
        return { status: "derived", version };
      }
    } finally {
      cut.doc.docs.free();
    }
  }
  return { status: "deferred" };
}

async function deriveDocumentOutputs(
  cut: DocumentDerivationCut,
  readCut: ReadCut,
): Promise<DocumentDerivationOutputs> {
  const read = await readCut(cut);
  const { blocks } = read;
  const links = cut.holderUri
    ? deriveDocumentLinkRows({ occurrences: read.links, holderUri: cut.holderUri })
    : [];
  return {
    blocks,
    wordCount: read.wordCount,
    documentBytes: blocks.reduce((sum, block) => sum + Buffer.byteLength(block.text, "utf8"), 0),
    documentHash: documentHash(blocks, links),
    comment: read.comment,
    links,
  };
}

export function createCutReader(deps: { codec(): AgentEditCodecFactory }): ReadCut {
  return async ({ doc, holderUri }) => {
    const verbatim = doc.codeFiletype !== null;
    const blocks = doc.project();
    const { markup } = deps.codec();
    const read = grepBlocksOf(blocks, markup, verbatim);
    const comment =
      holderUri && classifyDocumentKind(holderUri) === "comment"
        ? parseCommentMarkdown(
            markup.serialize(
              blocks.map(({ node }) => node),
              UNSCOPED_DOCUMENT_LINKS,
            ),
          )
        : null;
    return {
      comment,
      wordCount: read.reduce(
        (sum, { block, text }) =>
          sum + (block.node.type.name === "frontmatter" ? 0 : countWords(text)),
        0,
      ),
      blocks: read.map(({ block, destinationFree, text }) => ({
        id: block.key,
        text,
        contentHash: sha256(destinationFree),
      })),
      links: walkLinkOccurrences(read.map(({ block }) => block.node)).map(({ kind, attrs }) => ({
        kind,
        ref: attrs.ref,
        href: attrs.href,
      })),
    };
  };
}

function sha256(text: string): Buffer {
  return createHash("sha256").update(text, "utf8").digest();
}

export function documentHash(
  blocks: readonly { contentHash: Buffer }[],
  links: readonly DocumentLinkRow[],
): Buffer {
  const hash = createHash("sha256");
  for (const block of blocks) hash.update(block.contentHash);
  hash.update(Uint8Array.of(0));
  const facts = links.map((row) => JSON.stringify([row.linkKey, row.address, row.occurrences]));
  hash.update(facts.sort().join("\n"), "utf8");
  return hash.digest();
}
