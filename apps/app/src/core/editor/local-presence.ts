import { EphemeralStore, type Value } from "loro-crdt";

export type PeerState = { [field: string]: Value };

export type PeerAwareness = {
  readonly clientID: string;
  getStates(): Map<string, PeerState>;
  on(event: "change", handler: () => void): void;
  off(event: "change", handler: () => void): void;
};

export type LocalPresenceFields = {
  readonly peers: PeerAwareness;
  setField: (field: string, value: Value) => void;
  localState: () => PeerState | null;
  readonly caretPublisher: { current: object | null };
};
export type PresenceTransport = {
  apply(update: Uint8Array): void;
  encodeSelf(): Uint8Array;
  subscribeLocalUpdates(listener: (update: Uint8Array) => void): () => void;
  resetRemote(): void;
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
        const own = store.get(self) === undefined ? null : store.encode(self);
        store.destroy();
        store = new EphemeralStore(PRESENCE_TIMEOUT_MS);
        watch(store);
        if (own) store.apply(own);
        notify();
      },
    },
    peers: {
      clientID: self,
      getStates: () => new Map(Object.entries(store.getAllStates()) as [string, PeerState][]),
      on: (_event, handler) => handlers.add(handler),
      off: (_event, handler) => handlers.delete(handler),
    },
    setField,
    localState: () => desired,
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
      localState: presence.localState,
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
