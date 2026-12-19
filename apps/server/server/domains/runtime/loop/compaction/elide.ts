import {
  type DocumentRevisionEvidence,
  referenceOccurrenceContent,
} from "@meridian/contracts/protocol";
import {
  type Block,
  heldCallReason,
  type JsonObject,
  type ToolContentPart,
} from "@meridian/contracts/threads";
import { ToolCallPairing } from "@meridian-flow/runtime/gateway";
import {
  stripAttachedInstructions,
  withoutAttachedInstructions,
} from "../../../../shared/space-instructions.js";
import type { CompactionMetadata } from "../../../threads/index.js";
import { type DocumentTextPolicy, showsDocumentText } from "../../tools/document-text.js";
import { textContent } from "../../tools/tool-content.js";
import { elideReferenceRead } from "../prompt/reference-context.js";
import type { RetainedTurnSlice } from "./tail.js";

export type DocumentTextPolicies = (toolName: string) => DocumentTextPolicy | undefined;
export type RecordedDocuments = ReadonlyMap<
  string,
  readonly DocumentRevisionEvidence[] | undefined
>;
export type ModelElisions = NonNullable<CompactionMetadata["elisions"]>;

const bySequence = (blocks: readonly Block[]) =>
  [...blocks].sort((a, b) => a.sequence - b.sequence);

function documentPairs(ordered: readonly Block[], policies: DocumentTextPolicies) {
  const calls = new ToolCallPairing<Block>();
  return ordered.flatMap((result) => {
    if (result.blockType === "tool_use") {
      calls.call((result.content as JsonObject).toolCallId as string, result);
      return [];
    }
    if (result.blockType !== "tool_result") return [];
    const content = result.content as JsonObject;
    if (heldCallReason(content.result) !== null) return [];
    if (content.isError && !showsDocumentText(content.result as JsonObject)) return [];
    const call = calls.answer(content.toolCallId as string);
    if (!call) return [];
    const tool = call.content as JsonObject;
    const policy = policies(tool.toolName as string);
    const input = (tool.input ?? {}) as JsonObject;
    const kind = showsDocumentText(content.result as JsonObject) ? "read" : policy?.kind;
    return policy ? [{ call, result, input, policy, kind }] : [];
  });
}

export function collectRecordedDocuments(
  slices: readonly RetainedTurnSlice[],
  policies: DocumentTextPolicies,
): RecordedDocuments {
  const recorded = new Map<string, readonly DocumentRevisionEvidence[] | undefined>();
  for (const { turn, blocks } of slices) {
    const ordered = bySequence(blocks);
    for (const { result } of documentPairs(ordered, policies)) {
      const metadata = (result.content as JsonObject).metadata as JsonObject | undefined;
      recorded.set(
        result.id,
        metadata?.documentRevisions as DocumentRevisionEvidence[] | undefined,
      );
    }
    // Insert compaction evidence in reverse Map order; the recent picker reverses insertion order
    const referenceBlocks = turn.role === "compaction" ? [...ordered].reverse() : ordered;
    for (const block of referenceBlocks) {
      const reference = referenceOccurrenceContent(block);
      if (reference?.kind === "document" && reference.read)
        recorded.set(block.id, [
          {
            documentId: reference.documentId,
            uri: reference.uri,
            revision: reference.read.revision,
          },
        ]);
    }
  }
  return recorded;
}

function staleRefs(
  refs: readonly DocumentRevisionEvidence[],
  current: ReadonlyMap<string, string | null>,
): DocumentRevisionEvidence[] {
  return refs.filter(
    (ref) =>
      ref.revision === null ||
      !current.get(ref.documentId) ||
      current.get(ref.documentId) !== ref.revision,
  );
}

export function changedDocuments(
  recorded: RecordedDocuments,
  current: ReadonlyMap<string, string | null>,
): DocumentRevisionEvidence[] {
  return [...recorded.values()].flatMap((refs) => (refs ? staleRefs(refs, current) : []));
}

function elisionOf(
  refs: readonly DocumentRevisionEvidence[] | undefined,
  current: ReadonlyMap<string, string | null>,
  reshown: ReadonlySet<string>,
): { targets: DocumentRevisionEvidence[]; treatment: "stale" | "reshown" } | null {
  if (refs === undefined) return { targets: [], treatment: "stale" };
  const changed = staleRefs(refs, current);
  const targets = refs.filter((ref) => changed.includes(ref) || reshown.has(ref.documentId));
  if (targets.length === 0) return null;
  const stale = changed.some((ref) => !reshown.has(ref.documentId));
  return { targets, treatment: stale ? "stale" : "reshown" };
}

export function planModelElisions(input: {
  retainedSuffix: readonly RetainedTurnSlice[];
  recorded: RecordedDocuments;
  current: ReadonlyMap<string, string | null>;
  reshown?: ReadonlySet<string>;
  policies: DocumentTextPolicies;
}): ModelElisions {
  const { retainedSuffix, recorded, current, policies } = input;
  const reshown = input.reshown ?? new Set<string>();
  const elisions: ModelElisions = [];
  const elidedBlockIds = new Set<string>();
  for (const { blocks } of retainedSuffix) {
    for (const { call, result, input: toolInput, policy, kind } of documentPairs(
      bySequence(blocks),
      policies,
    )) {
      const elision = elisionOf(recorded.get(result.id), current, reshown);
      if (!elision) continue;
      const { targets, treatment: why } = elision;
      const uris = [...new Set(targets.flatMap((ref) => (ref.uri ? [ref.uri] : [])))];
      const replacement = policy.elide(
        { input: toolInput, result: (result.content as JsonObject).result },
        targets,
        why,
      );
      const treatment =
        why === "reshown" ? "reshown" : kind === "write" ? "stale_write" : "stale_read";
      if (replacement.input !== undefined)
        elisions.push({
          blockId: call.id,
          treatment,
          uris,
          content: { ...(call.content as JsonObject), input: replacement.input },
        });
      const resultContent = result.content as JsonObject;
      const cleanedMetadata = withoutAttachedInstructions(
        resultContent.metadata as JsonObject | undefined,
      );
      elidedBlockIds.add(result.id);
      elisions.push({
        blockId: result.id,
        treatment,
        uris,
        content: {
          ...resultContent,
          content: textContent(replacement.text),
          ...(cleanedMetadata !== undefined ? { metadata: cleanedMetadata } : {}),
        },
      });
    }
    for (const block of blocks) {
      if (block.blockType === "tool_result" && !elidedBlockIds.has(block.id)) {
        const resultContent = block.content as JsonObject;
        const metadata = resultContent.metadata as JsonObject | undefined;
        if (metadata?.attachedInstructions === true) {
          const parts = (resultContent.content ?? []) as unknown as ToolContentPart[];
          const cleanedMetadata = withoutAttachedInstructions(metadata);
          elidedBlockIds.add(block.id);
          elisions.push({
            blockId: block.id,
            treatment: "instructions",
            uris: [],
            content: {
              ...resultContent,
              content: stripAttachedInstructions(parts, metadata),
              ...(cleanedMetadata !== undefined ? { metadata: cleanedMetadata } : {}),
            },
          });
        }
        continue;
      }
      const reference = referenceOccurrenceContent(block);
      if (reference?.kind !== "document" || !reference.read) continue;
      const elision = elisionOf(recorded.get(block.id), current, reshown);
      if (elision) {
        elidedBlockIds.add(block.id);
        elisions.push({
          blockId: block.id,
          treatment: elision.treatment === "reshown" ? "reshown" : "stale_read",
          uris: [reference.uri],
          content: elideReferenceRead(reference, elision.treatment),
        });
      } else if (reference.read.instructionsText !== undefined) {
        const { instructionsText: _, ...restRead } = reference.read;
        elidedBlockIds.add(block.id);
        elisions.push({
          blockId: block.id,
          treatment: "instructions",
          uris: [],
          content: { ...reference, read: restRead },
        });
      }
    }
  }
  return structuredClone(elisions);
}
