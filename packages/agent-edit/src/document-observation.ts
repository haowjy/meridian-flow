import {
  type DocKey,
  decodeEnvelope,
  encodeEnvelope,
  STRUCTURE_KEY,
  type TextDocKey,
} from "@meridian/document-model";
import { decodeFrontiers, encodeFrontiers } from "loro-crdt";
import type { FrontierMap, ObservationFrontier } from "./frontier.js";
import type { LoroDocument } from "./model/loro-model.js";

export type SeenParagraph = { cut: FrontierMap; texts: readonly TextDocKey[] };
export type SeenMap = ReadonlyMap<string, SeenParagraph>;

export interface LabelSnapshot {
  blockIds: readonly string[];
  cut: FrontierMap;
}

type ObservationMetadata = {
  labels?: { mode: "replace" | "seed"; blockIds: readonly string[] };
  seen: [string, TextDocKey[]][];
};

export interface DocumentObservation {
  label: LabelSnapshot | null;
  seen: SeenMap;
}

export function documentObservation(
  rows: readonly Pick<ObservationFrontier, "snapshot">[],
): DocumentObservation {
  let label: LabelSnapshot | null = null;
  let replaced = false;
  const seen = new Map<string, SeenParagraph>();
  for (let index = rows.length - 1; index >= 0; index--) {
    const delta = decodeObservation(rows[index].snapshot);
    if (!delta) continue;
    const nextLabel: ObservationMetadata["labels"] = replaced ? undefined : delta.metadata.labels;
    const newSeen = delta.metadata.seen.filter(([id]) => !seen.has(id));
    if (!nextLabel && newSeen.length === 0) continue;
    const keys = nextLabel
      ? undefined
      : new Set<DocKey>([STRUCTURE_KEY, ...newSeen.flatMap(([, texts]) => texts)]);
    const cut = decodeCut(delta.frontiers, keys);
    if (!cut) continue;
    if (nextLabel) {
      label = { blockIds: nextLabel.blockIds, cut };
      replaced = nextLabel.mode === "replace";
    }
    for (const [id, texts] of newSeen) seen.set(id, { cut, texts });
  }
  return { label, seen };
}

export function dominatedObservationIndices(
  rows: readonly Pick<ObservationFrontier, "snapshot">[],
): number[] {
  let replaced = false;
  const seen = new Set<string>();
  const dominated: number[] = [];
  for (let index = rows.length - 1; index >= 0; index--) {
    const delta = decodeObservation(rows[index].snapshot);
    if (!delta) continue;
    const contributesLabel = !replaced && Boolean(delta.metadata.labels);
    let contributesSeen = false;
    for (const [id] of delta.metadata.seen) {
      if (!seen.has(id)) {
        seen.add(id);
        contributesSeen = true;
      }
    }
    if (!contributesLabel && !contributesSeen) {
      dominated.push(index);
      continue;
    }
    if (!replaced && delta.metadata.labels?.mode === "replace") {
      replaced = true;
    }
  }
  return dominated;
}

type LabelAdvance = NonNullable<ObservationMetadata["labels"]>["mode"];

export type ObserveCut = (
  shown: ReadonlySet<string>,
  labels?: LabelAdvance,
) => ObservationFrontier | undefined;

export function observeDocument(
  copy: LoroDocument,
  room: string,
  shown: ReadonlySet<string>,
  labels?: LabelAdvance,
): ObservationFrontier | undefined {
  return shown.size || labels ? observeCut(copy, room)(shown, labels) : undefined;
}

export function observeCut(copy: LoroDocument, room: string): ObserveCut {
  const cut = copy.docs.frontiers();
  const blockIds: string[] = [];
  const textKeys = new Map<string, TextDocKey[]>();
  for (const block of copy.top()) {
    blockIds.push(block.id);
    const texts: TextDocKey[] = [];
    const visit = (node: typeof block) => {
      if (node.kind === "container") {
        for (const child of node.children) visit(child);
      } else {
        const key = copy.docs.shownTextKey(node.id);
        if (cut.has(key)) texts.push(key);
      }
    };
    visit(block);
    textKeys.set(block.id, texts);
  }
  return (shown, labels) => {
    if (!labels && !shown.size) return;
    const seen: ObservationMetadata["seen"] = [];
    for (const id of shown) {
      const texts = textKeys.get(id);
      if (texts) seen.push([id, texts]);
    }
    const metadata: ObservationMetadata = { seen };
    if (labels) metadata.labels = { mode: labels, blockIds };
    const frontiers = labels
      ? cut
      : new Map(
          [STRUCTURE_KEY as DocKey, ...seen.flatMap(([, texts]) => texts)].map((key) => [
            key,
            cut.get(key) as NonNullable<ReturnType<FrontierMap["get"]>>,
          ]),
        );
    return { room, snapshot: encodeObservation(metadata, frontiers) };
  };
}

function encodeObservation(metadata: ObservationMetadata, frontiers: FrontierMap): Uint8Array {
  const header = new TextEncoder().encode(JSON.stringify(metadata));
  const data = encodeEnvelope(
    new Map([...frontiers].map(([key, at]) => [key, encodeFrontiers(at)])),
  );
  const bytes = new Uint8Array(5 + header.length + data.length);
  bytes[0] = 2;
  new DataView(bytes.buffer).setUint32(1, header.length);
  bytes.set(header, 5);
  bytes.set(data, 5 + header.length);
  return bytes;
}

function decodeObservation(
  bytes: Uint8Array,
): { metadata: ObservationMetadata; frontiers: Uint8Array } | null {
  if (bytes[0] !== 2 || bytes.length < 5) return null;
  try {
    const end = 5 + new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getUint32(1);
    const metadata = JSON.parse(
      new TextDecoder().decode(bytes.subarray(5, end)),
    ) as ObservationMetadata;
    if (
      !Array.isArray(metadata.seen) ||
      metadata.seen.some(
        (entry) =>
          !Array.isArray(entry) ||
          typeof entry[0] !== "string" ||
          !Array.isArray(entry[1]) ||
          entry[1].some((key) => typeof key !== "string"),
      ) ||
      (metadata.labels &&
        ((metadata.labels.mode !== "replace" && metadata.labels.mode !== "seed") ||
          !Array.isArray(metadata.labels.blockIds) ||
          metadata.labels.blockIds.some((id) => typeof id !== "string")))
    )
      return null;
    return { metadata, frontiers: bytes.subarray(end) };
  } catch {
    return null;
  }
}

function decodeCut(bytes: Uint8Array, keys?: ReadonlySet<DocKey>): FrontierMap | null {
  try {
    const cut = new Map(
      [...decodeEnvelope(bytes)].flatMap(([key, data]) =>
        !keys || keys.has(key) ? [[key, decodeFrontiers(data)] as const] : [],
      ),
    );
    return cut.has(STRUCTURE_KEY) ? cut : null;
  } catch {
    return null;
  }
}
