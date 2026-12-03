import {
  type CommitAuthor,
  type DocKey,
  type DocVersion,
  decodeEnvelope,
  docVersion,
  plainVersion,
  type RoomDocs,
  readCommitMessage,
  updateEnd,
  withVector,
} from "@meridian/document-model";
import type { Frontiers, LoroDoc, PeerID } from "loro-crdt";

import { type DocumentObservation, documentObservation } from "./document-observation.js";

export interface ShownBlock {
  blockId: string;
  body: string;
}

export interface ObservationFrontier {
  room: string;
  snapshot: Uint8Array;
}

export type FrontierLookup = (documentId: string) => Promise<DocumentObservation | null>;

export interface FrontierLookups {
  recording?: FrontierLookup;
  planning?: FrontierLookup;
  planningShown?: (documentId: string) => Promise<readonly ShownBlock[]>;
  reply?: ReplyMutations;
}

export interface ReplyMutations {
  updates(docId: string): readonly Uint8Array[];
  append(docId: string, updates: readonly Uint8Array[]): void;
  created(docId: string): boolean;
  noteCreated(docId: string): void;
  checkpoint(): () => void;
  clear(): void;
}

export function createReplyMutations(): ReplyMutations {
  const docs = new Map<string, Uint8Array[]>();
  const created = new Set<string>();
  return {
    updates: (docId) => docs.get(docId) ?? [],
    append(docId, updates) {
      if (updates.length) docs.set(docId, [...(docs.get(docId) ?? []), ...updates]);
    },
    created: (docId) => created.has(docId),
    noteCreated: (docId) => created.add(docId),
    checkpoint() {
      const kept = new Map(docs);
      const keptCreated = new Set(created);
      return () => {
        docs.clear();
        for (const [docId, updates] of kept) docs.set(docId, updates);
        created.clear();
        for (const docId of keptCreated) created.add(docId);
      };
    },
    clear() {
      docs.clear();
      created.clear();
    },
  };
}

export type FrontierMap = ReadonlyMap<DocKey, Frontiers>;

type Vector = Map<PeerID, number>;

const vectorOf = (doc: LoroDoc, at: Frontiers): Vector =>
  new Map(plainVersion(doc.frontiersToVV(at)));

function merged(into: Vector, from: DocVersion): Vector {
  for (const [peer, end] of from) if ((into.get(peer) ?? 0) < end) into.set(peer, end);
  return into;
}

/**
 * Whether `at` is a version `doc` can be checked out at: every id in it is in the doc, and none
 * lies below a shallow doc's cutoff (design §5's first check, made explicitly: a diff from below
 * the cutoff sometimes answers instead of throwing, loro#1294).
 */
export function usableIn(doc: LoroDoc, at: Frontiers): boolean {
  const have = docVersion(doc);
  if (at.some((id) => (have.get(id.peer) ?? 0) <= id.counter)) return false;
  if (!doc.isShallow()) return true;
  const since = plainVersion(doc.shallowSinceVV());
  const roots = doc.shallowSinceFrontiers();
  return !at.some(
    (id) =>
      id.counter < (since.get(id.peer) ?? 0) &&
      !roots.some((root) => root.peer === id.peer && root.counter === id.counter),
  );
}

export function planningFrontiers(
  docs: RoomDocs,
  recorded: FrontierMap,
  own: readonly Uint8Array[],
): Map<DocKey, Frontiers> | null {
  const vectors = new Map<DocKey, Vector>();
  for (const [key, at] of recorded) {
    const doc = docs.docAtRead(key, at);
    if (!doc || !usableIn(doc, at)) return null;
    vectors.set(key, vectorOf(doc, at));
  }
  for (const batch of own)
    for (const [key, bytes] of decodeEnvelope(batch)) {
      vectors.set(key, merged(vectors.get(key) ?? new Map(), updateEnd(bytes)));
    }
  const out = new Map<DocKey, Frontiers>();
  for (const [key, vector] of vectors) {
    const heads = [...vector].map(([peer, end]) => ({ peer, counter: end - 1 }));
    const doc = docs.docAtRead(key, heads);
    if (!doc) return null;
    out.set(
      key,
      withVector(vector, (vv) => doc.vvToFrontiers(vv)),
    );
  }
  return out;
}

export async function observedDocument(
  lookup: FrontierLookup | undefined,
  documentId: string,
): Promise<DocumentObservation> {
  return (await lookup?.(documentId)) ?? documentObservation([]);
}

export function sameFrontiers(a: Frontiers, b: Frontiers): boolean {
  if (a.length !== b.length) return false;
  return a.every((id) => b.some((other) => other.peer === id.peer && other.counter === id.counter));
}

export function authorsSince(
  doc: LoroDoc,
  from: Frontiers | undefined,
): (CommitAuthor | undefined)[] {
  const authors: (CommitAuthor | undefined)[] = [];
  for (const span of doc.findIdSpansBetween(from ?? [], doc.frontiers()).forward) {
    let counter = span.counter;
    while (counter < span.counter + span.length) {
      const change = doc.getChangeAt({ peer: span.peer, counter });
      authors.push(readCommitMessage(change.message).by);
      counter = change.counter + change.length;
    }
  }
  return authors;
}
