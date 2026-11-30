import { EphemeralStore, type Value } from "loro-crdt";
import type { PresenceTransport } from "@/core/transport/loro-room-transport";

export type PeerState = { [field: string]: Value };

export type Peers = {
  readonly self: string;
  /** The other peers' states, as of now. */
  others(): [string, PeerState][];
  /** Called when a peer's state changed; returns the unsubscribe. */
  subscribe(handler: () => void): () => void;
};

export type LocalPresenceFields = {
  readonly peers: Peers;
  setField: (field: string, value: Value) => void;
  readonly caretPublisher: { current: object | null };
};
export type LocalPresence = LocalPresenceFields & {
  readonly store: EphemeralStore;
  readonly transport: PresenceTransport;
  suspend: () => void;
  resume: () => void;
  release: () => void;
};

const PRESENCE_TIMEOUT_MS = 30_000;

export function createLocalPresence(self: string): LocalPresence {
  let store = new EphemeralStore(PRESENCE_TIMEOUT_MS);
  let suspensions = 0;
  let desired: PeerState | null = null;
  const handlers = new Set<() => void>();
  const notify = () => {
    for (const handler of [...handlers]) handler();
  };
  const localListeners = new Set<(update: Uint8Array) => void>();
  const watch = (watched: EphemeralStore) => {
    watched.subscribe((event) => {
      if (event.by !== "local") notify();
    });
    watched.subscribeLocalUpdates((update) => {
      for (const listener of [...localListeners]) listener(update);
    });
  };
  watch(store);
  // Peers drop an entry PRESENCE_TIMEOUT_MS after its last write, so a still caret is re-sent.
  const refresh = setInterval(() => {
    if (suspensions === 0 && desired) store.set(self, desired);
  }, PRESENCE_TIMEOUT_MS / 3);

  const setField = (field: string, value: Value): void => {
    desired = { ...(desired ?? {}), [field]: value };
    if (suspensions === 0) store.set(self, desired);
  };

  return {
    get store() {
      return store;
    },
    transport: {
      apply: (update) => store.apply(update),
      encodeSelf: () => (store.get(self) === undefined ? new Uint8Array() : store.encode(self)),
      subscribeLocalUpdates(listener) {
        localListeners.add(listener);
        return () => localListeners.delete(listener);
      },
      resetRemote() {
        store.destroy();
        store = new EphemeralStore(PRESENCE_TIMEOUT_MS);
        if (suspensions === 0 && desired) store.set(self, desired);
        watch(store);
        notify();
      },
    },
    peers: {
      self,
      others: () =>
        Object.entries(store.getAllStates()).filter(([id]) => id !== self) as [string, PeerState][],
      subscribe(handler) {
        handlers.add(handler);
        return () => handlers.delete(handler);
      },
    },
    setField,
    caretPublisher: { current: null },
    suspend() {
      if (suspensions++ > 0) return;
      store.delete(self);
    },
    resume() {
      if (suspensions === 0) return;
      suspensions -= 1;
      if (suspensions > 0) return;
      if (desired) store.set(self, desired);
    },
    release() {
      clearInterval(refresh);
      suspensions = 0;
      desired = null;
      handlers.clear();
      localListeners.clear();
      store.destroy();
    },
  };
}

export function gateCaretPresence(
  presence: LocalPresenceFields,
  publishing: () => boolean,
): { presence: LocalPresenceFields; retire: () => void } {
  const publisher = presence.caretPublisher;
  const self = {};
  return {
    presence: {
      peers: presence.peers,
      caretPublisher: publisher,
      setField(field, value) {
        if (field !== "cursor") return presence.setField(field, value);
        if (!publishing()) return;
        publisher.current = self;
        presence.setField(field, value);
      },
    },
    retire() {
      if (publisher.current !== self) return;
      publisher.current = null;
      presence.setField("cursor", null);
    },
  };
}
