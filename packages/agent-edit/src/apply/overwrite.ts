import type { AgentEditCodec } from "../codec-adapter.js";
import type { Block } from "../codec-types.js";
import type { DocumentAddress } from "../document-address.js";
import type { LoroBlock, LoroDocument } from "../model/loro-model.js";
import {
  type ResolveWriteContext,
  type ResolveWriteParams,
  type ResolveWriteResult,
  resolveWrite,
} from "../resolver/resolve.js";
import { applyEdits } from "./apply-edits.js";

export function resolveOverwrite(
  ctx: ResolveWriteContext & { doc: LoroDocument },
  documentAddress: DocumentAddress,
  written: Pick<ResolveWriteParams, "content" | "parsedContent" | "blocks">,
  empty: boolean,
): ResolveWriteResult {
  return resolveWrite(
    ctx,
    empty
      ? { command: "remove", documentAddress, wholeDocument: true }
      : { command: "replace", documentAddress, ...written, wholeDocument: true },
  );
}

export function overwriteWithAssigned(input: {
  doc: LoroDocument;
  codec: AgentEditCodec;
  documentId: string;
  content: string;
  blocks: readonly Block[];
}): { ok: true } | { ok: false; code: string; message: string } {
  const handle = input.doc;
  const current = handle.blocks();
  const blank = current.length === 1 && isBlankParagraph(current[0]);
  if (current.length === 0 || blank) {
    const only = current[0] ?? null;
    if (input.blocks.length > 0) handle.insertBlocks(only, { blocks: [...input.blocks] });
    // A Loro document with no block reads as one unstored empty paragraph, which goes away
    // by itself once a block shows; a stored one is deleted.
    if (only?.isLive()) handle.deleteBlock(only);
    return { ok: true };
  }
  const resolved = resolveOverwrite(
    { doc: handle, codec: input.codec, links: "preassigned" },
    { documentId: input.documentId, filePath: "document" },
    { content: input.content, parsedContent: { blocks: [...input.blocks] } },
    input.blocks.length === 0,
  );
  if (!resolved.ok) return { ok: false, ...resolved.error };
  if (resolved.edits.length === 0) return { ok: true };
  const applied = applyEdits(handle, resolved.edits);
  return applied.ok ? { ok: true } : { ok: false, ...applied.error };
}

function isBlankParagraph(block: LoroBlock): boolean {
  return (
    block.document.shape(block.id)?.node === "paragraph" &&
    block.headingLevel() === undefined &&
    block.text() === ""
  );
}
