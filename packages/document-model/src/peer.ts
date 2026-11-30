import { PEER_ID_LIMIT, SERVER_PEER_LIMIT } from "@meridian/contracts/protocol";
import type { PeerID } from "loro-crdt";

/**
 * Peer ids (design §4). Every writer takes a fresh one: each client session per room, the server's
 * own writer, and every AI turn and command. Loro 1.18 throws on a pending update that names the
 * importing doc's own peer at its next counter, so two writers never share one. Draft text
 * has one marked peer per doc, so histories of the same block can merge.
 *
 * The server's writers take ids below `SERVER_PEER_LIMIT` and clients take ids at or above it, so
 * a reader can tell the server's own ops from a client's by the id alone (on `main`, the "client
 * id below 1,000" rule of the tree list). The limits live in `@meridian/contracts/protocol`, which
 * refuses a Join whose peer is outside the client range.
 */

export type PeerId = PeerID;

function randomBelow(limit: bigint, crypto: Crypto): bigint {
  const words = new BigUint64Array(1);
  crypto.getRandomValues(words);
  return words[0] % limit;
}

export function freshPeerId(crypto: Crypto = globalThis.crypto): PeerId {
  const peer = SERVER_PEER_LIMIT + randomBelow(CLIENT_DRAFT_BIT - SERVER_PEER_LIMIT, crypto);
  return peer.toString() as PeerId;
}

export function freshServerPeerId(crypto: Crypto = globalThis.crypto): PeerId {
  return (1n + randomBelow(SERVER_DRAFT_BIT - 1n, crypto)).toString() as PeerId;
}

const SERVER_DRAFT_BIT = SERVER_PEER_LIMIT >> 1n;
const CLIENT_DRAFT_BIT = PEER_ID_LIMIT >> 1n;

export function peerBeside(peer: PeerId): PeerId {
  return isServerPeer(peer) ? freshServerPeerId() : freshPeerId();
}

export function draftTextPeer(peer: PeerId): PeerId {
  const bit = isServerPeer(peer) ? SERVER_DRAFT_BIT : CLIENT_DRAFT_BIT;
  return (BigInt(peerBeside(peer)) | bit).toString() as PeerId;
}

export function isDraftTextPeer(peer: PeerId): boolean {
  const bit = isServerPeer(peer) ? SERVER_DRAFT_BIT : CLIENT_DRAFT_BIT;
  return (BigInt(peer) & bit) !== 0n;
}

export function isServerPeer(peer: PeerId | bigint): boolean {
  return BigInt(peer) < SERVER_PEER_LIMIT;
}
