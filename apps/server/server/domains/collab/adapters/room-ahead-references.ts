import { parseLinkRef } from "@meridian/contracts";
import type { DocumentRoom } from "@meridian/contracts/protocol";
import {
  blockOfText,
  type DocKey,
  type RoomDocs,
  readDocument,
  readInline,
  STRUCTURE_KEY,
  structureValues,
} from "@meridian/document-model";
import { nodeOf } from "@meridian/loro-prosemirror";
import { walkLinkOccurrences } from "@meridian/markup/links";
import type { Schema } from "prosemirror-model";
import type { DocumentLastAddress } from "../../tree/index.js";
import { deriveDocumentLinkRows } from "../domain/document-link-rows.js";
import type { AheadRefRegistrar } from "../domain/ports/document-link-scope.js";

export function createRoomAheadCollector(input: {
  schema: Schema;
  lastAddress: DocumentLastAddress;
  registry: AheadRefRegistrar;
  onInvalid(error: Error): void;
}) {
  return (docs: RoomDocs, changed: ReadonlySet<DocKey>) => {
    const blocks = changed.has(STRUCTURE_KEY)
      ? readDocument(docs)
      : changedTextBlocks(docs, changed);
    const occurrences = walkLinkOccurrences(
      blocks.map((block) => nodeOf(input.schema, block)),
    ).flatMap(({ kind, attrs: { href, ref } }) =>
      ref?.startsWith("ahead:") ? [{ kind, href, ref }] : [],
    );
    if (!occurrences.length) return undefined;

    return async (
      room: DocumentRoom,
      owner: { projectId: string | null; userId: string | null },
      draftProjectId: string | undefined,
    ) => {
      const address = await input.lastAddress(
        room.documentId,
        room.kind === "fork" ? room.draftId : undefined,
      );
      if (!address) return;
      const projectId = draftProjectId ?? owner.projectId;
      const holder = projectId
        ? { holderProjectId: projectId }
        : { holderUserId: owner.userId as string };
      const registrations = deriveDocumentLinkRows({ occurrences, holderUri: address.uri }).flatMap(
        ({ linkKey, aheadId, address: target }) => {
          if (!aheadId || !target) return [];
          const ref = parseLinkRef(linkKey);
          return [
            {
              ...holder,
              aheadId,
              address: target,
              draftId: address.draftId,
              ...(ref?.kind === "ahead" && ref.targetDocumentId
                ? { targetDocumentId: ref.targetDocumentId }
                : {}),
            },
          ];
        },
      );
      await input.registry.register(registrations, {
        onInvalid: input.onInvalid,
        skipRegistered: true,
      });
    };
  };
}

function changedTextBlocks(docs: RoomDocs, changed: ReadonlySet<DocKey>) {
  if (changed.size === 0) return [];
  const ids = new Set(
    [...changed].flatMap((key) => {
      if (key === STRUCTURE_KEY) return [];
      const id = blockOfText(key);
      return docs.shownTextKey(id) === key ? [id] : [];
    }),
  );
  const values = structureValues(docs);
  return [...ids].flatMap((id) => {
    const node = values.value("node", id);
    const rule = typeof node === "string" ? docs.shape.node(node) : undefined;
    if (!rule?.textblock || typeof node !== "string") return [];
    return [
      {
        kind: "text" as const,
        id,
        node,
        attrs: {},
        inline: readInline(docs.textOf(id), rule, docs.shape),
      },
    ];
  });
}
