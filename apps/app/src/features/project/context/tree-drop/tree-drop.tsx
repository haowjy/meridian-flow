import type {
  ContextSiblingPosition,
  ProjectContextTreeScheme,
} from "@meridian/contracts/protocol";
import {
  createContext,
  type DragEvent,
  type HTMLAttributes,
  type ReactNode,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useSyncExternalStore,
} from "react";
import { clearDragHint, showDragHint } from "@/core/editor/landing/drag-hint-store";
import { dragPayloadKind } from "@/core/editor/landing/drag-payload";
import { captureDrop, type DroppedItems } from "@/lib/dropped-items";
import { entryDragOf } from "../entry-drag/drag-session";
import type { EntryDrag } from "../entry-drag/entry";

export type TreeDropTarget = {
  scheme: ProjectContextTreeScheme;
  treeRootId: string;
  folder: { entryId: string; path: string; uri: string; name: string } | null;
  position?: ContextSiblingPosition;
};

export type EntriesVerdict = { kind: "accept" | "refuse"; label: string };

export type EntriesRoute = {
  verdict(drag: EntryDrag, target: TreeDropTarget): EntriesVerdict | null;
  drop(drag: EntryDrag, target: TreeDropTarget, point: { x: number; y: number }): void;
};

export type FilesRoute = {
  verdict(target: TreeDropTarget): EntriesVerdict | null;
  drop(target: TreeDropTarget, items: DroppedItems): void;
};

export type TreeDropRoutes = {
  entries?: EntriesRoute;
  files?: FilesRoute;
};

export type TreeDropState = "idle" | "over" | "refused";

export type TreeDropOver = {
  key: string;
  refused: boolean;
  position?: ContextSiblingPosition;
};

const SPRING_MS = 600;

function activeSibling(over: TreeDropOver | null): { id: string; kind: DropEdge } | null {
  if (!over || over.refused || !over.position || !("siblingId" in over.position)) return null;
  return { id: over.position.siblingId, kind: over.position.kind as DropEdge };
}

function samePosition(
  a: ContextSiblingPosition | undefined,
  b: ContextSiblingPosition | undefined,
): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  return (
    ("siblingId" in a ? a.siblingId : undefined) === ("siblingId" in b ? b.siblingId : undefined)
  );
}

type Listener = () => void;

class TreeDropStore {
  routes: TreeDropRoutes;
  over: TreeDropOver | null = null;
  private counts = new Map<string, number>();
  private springs = new Map<string, ReturnType<typeof setTimeout>>();
  private gen = 0;
  private keyListeners = new Map<string, Set<Listener>>();
  private siblingListeners = new Map<string, Set<Listener>>();
  private overListeners = new Set<Listener>();

  constructor(routes: TreeDropRoutes) {
    this.routes = routes;
  }

  private stopSpring(key: string) {
    const timer = this.springs.get(key);
    if (timer) clearTimeout(timer);
    this.springs.delete(key);
  }

  private notifyMap(map: Map<string, Set<Listener>>, key: string) {
    const set = map.get(key);
    if (!set) return;
    for (const listener of set) listener();
  }

  private setOver(next: TreeDropOver | null) {
    const prev = this.over;
    if (
      prev === next ||
      (prev &&
        next &&
        prev.key === next.key &&
        prev.refused === next.refused &&
        samePosition(prev.position, next.position))
    ) {
      return;
    }
    this.over = next;

    if (prev?.key !== next?.key) {
      if (prev) this.notifyMap(this.keyListeners, prev.key);
      if (next) this.notifyMap(this.keyListeners, next.key);
    } else if (prev && next && prev.refused !== next.refused) {
      this.notifyMap(this.keyListeners, next.key);
    }

    const prevSib = activeSibling(prev);
    const nextSib = activeSibling(next);
    if (prevSib?.id !== nextSib?.id || prevSib?.kind !== nextSib?.kind) {
      if (prevSib) this.notifyMap(this.siblingListeners, prevSib.id);
      if (nextSib && nextSib.id !== prevSib?.id) this.notifyMap(this.siblingListeners, nextSib.id);
    }

    for (const listener of this.overListeners) listener();
  }

  enter(over: TreeDropOver, reveal: (() => void) | undefined) {
    const { key, refused } = over;
    this.counts.set(key, (this.counts.get(key) ?? 0) + 1);
    this.setOver(over);
    if (!refused && reveal && !this.springs.has(key)) {
      this.springs.set(
        key,
        setTimeout(() => {
          this.springs.delete(key);
          reveal();
        }, SPRING_MS),
      );
    }
  }

  relight(over: TreeDropOver) {
    if (this.over?.key !== over.key || this.over.refused !== over.refused) {
      this.setOver(over);
    }
    if (over.refused) this.stopSpring(over.key);
  }

  leave(key: string) {
    const next = (this.counts.get(key) ?? 0) - 1;
    if (next > 0) {
      this.counts.set(key, next);
      return;
    }
    this.counts.delete(key);
    this.stopSpring(key);
    clearDragHint(key);
    if (this.over?.key === key) this.setOver(null);
  }

  end() {
    this.gen += 1;
    this.counts.clear();
    for (const timer of this.springs.values()) clearTimeout(timer);
    this.springs.clear();
    this.setOver(null);
  }

  generation() {
    return this.gen;
  }

  subscribeKey(key: string, listener: Listener): () => void {
    let set = this.keyListeners.get(key);
    if (!set) {
      set = new Set();
      this.keyListeners.set(key, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.keyListeners.delete(key);
    };
  }

  subscribeSibling(siblingId: string, listener: Listener): () => void {
    let set = this.siblingListeners.get(siblingId);
    if (!set) {
      set = new Set();
      this.siblingListeners.set(siblingId, set);
    }
    set.add(listener);
    return () => {
      set.delete(listener);
      if (set.size === 0) this.siblingListeners.delete(siblingId);
    };
  }

  subscribeOver(listener: Listener): () => void {
    this.overListeners.add(listener);
    return () => {
      this.overListeners.delete(listener);
    };
  }

  stateFor(key: string): TreeDropState {
    if (this.over?.key !== key) return "idle";
    return this.over.refused ? "refused" : "over";
  }

  edgeFor(siblingId: string): DropEdge | null {
    const sib = activeSibling(this.over);
    return sib && sib.id === siblingId ? sib.kind : null;
  }
}

const ScopeContext = createContext<TreeDropStore | null>(null);

const NOOP_SUBSCRIBE = () => () => {};

export function treeDropTargetKey(target: TreeDropTarget): string {
  return `${target.scheme}:${target.folder?.entryId ?? target.treeRootId}:${JSON.stringify(target.position)}`;
}

/**
 * Holds the route and the one lit target for a list. A folder row and every
 * row inside it share one target: the next row's `dragenter` arrives before the
 * last one's `dragleave`, so a per-target count, not any single element,
 * decides when the target goes dark. Counts, the lit target and spring timers
 * end together when a drag ends anywhere (Escape, a drop elsewhere).
 */
export function TreeDropScope({
  routes,
  children,
}: {
  routes: TreeDropRoutes;
  children: ReactNode;
}) {
  const storeRef = useRef<TreeDropStore | null>(null);
  if (!storeRef.current) storeRef.current = new TreeDropStore(routes);
  const store = storeRef.current;
  store.routes = routes;

  useEffect(() => {
    const end = () => store.end();
    window.addEventListener("dragend", end);
    window.addEventListener("drop", end);
    return () => {
      window.removeEventListener("dragend", end);
      window.removeEventListener("drop", end);
      store.end();
    };
  }, [store]);

  return <ScopeContext.Provider value={store}>{children}</ScopeContext.Provider>;
}

/** Subscribes to the active drop target for overlays that span multiple virtualized rows. */
export function useTreeDropOver(): TreeDropOver | null {
  const store = useContext(ScopeContext);
  const subscribe = useCallback(
    (listener: Listener) => (store ? store.subscribeOver(listener) : () => {}),
    [store],
  );
  return useSyncExternalStore(
    subscribe,
    () => store?.over ?? null,
    () => null,
  );
}

type DropProps = Pick<
  HTMLAttributes<HTMLElement>,
  "onDragEnter" | "onDragOver" | "onDragLeave" | "onDrop"
>;

const NO_PROPS: DropProps = {};

const claimed = new WeakSet<Event>();

type Payload = { kind: "entries"; drag: EntryDrag } | { kind: "files" };

export type RowEdges = {
  folder: TreeDropTarget["folder"];
  siblingId: string;
  band: number;
  after: boolean;
};

export type DropEdge = "before" | "after";

function targetAt(target: TreeDropTarget, edges: RowEdges | undefined, event: DragEvent) {
  if (!edges) return target;
  const rect = event.currentTarget.getBoundingClientRect();
  const y = event.clientY - rect.top;
  const band = rect.height * edges.band;
  const kind: DropEdge | null =
    y < band ? "before" : edges.after && y > rect.height - band ? "after" : null;
  if (!kind) return target;
  return {
    scheme: target.scheme,
    treeRootId: target.treeRootId,
    folder: edges.folder,
    position: { kind, siblingId: edges.siblingId },
  };
}

export function useTreeDropTarget(
  target: TreeDropTarget | { revealKey: string },
  options: { reveal?: () => void; edges?: RowEdges; subscribeState?: boolean } = {},
): { dropProps: DropProps; dropState: TreeDropState; edge: DropEdge | null } {
  const store = useContext(ScopeContext);
  const key = "revealKey" in target ? target.revealKey : treeDropTargetKey(target);
  const siblingId = options.edges?.siblingId ?? null;
  const subscribeState = options.subscribeState ?? true;
  const held = useRef<{ generation: number; key: string } | null>(null);
  const latest = useRef({ target, store, ...options });
  latest.current = { target, store, ...options };

  const subscribeDropState = useCallback(
    (listener: Listener) =>
      store && subscribeState ? store.subscribeKey(key, listener) : NOOP_SUBSCRIBE(),
    [store, subscribeState, key],
  );
  const dropState = useSyncExternalStore<TreeDropState>(
    subscribeDropState,
    () => (store && subscribeState ? store.stateFor(key) : "idle"),
    () => "idle",
  );

  const subscribeEdge = useCallback(
    (listener: Listener) =>
      store && siblingId ? store.subscribeSibling(siblingId, listener) : NOOP_SUBSCRIBE(),
    [store, siblingId],
  );
  const edge = useSyncExternalStore(
    subscribeEdge,
    () => (store && siblingId ? store.edgeFor(siblingId) : null),
    () => null,
  );

  const claim = useCallback((event: DragEvent): Payload | null => {
    const currentStore = latest.current.store;
    if (!currentStore || claimed.has(event.nativeEvent)) return null;
    const kind = dragPayloadKind(Array.from(event.dataTransfer?.types ?? []));
    if (kind === "none" || !currentStore.routes[kind]) return null;
    let payload: Payload = { kind: "files" };
    if (kind === "entries") {
      const drag = entryDragOf(event);
      if (!drag) return null;
      payload = { kind, drag };
    }
    claimed.add(event.nativeEvent);
    return payload;
  }, []);

  const resolve = useCallback((event: DragEvent, payload: Payload) => {
    const { target: own, edges } = latest.current;
    if ("revealKey" in own) return { target: null, key: own.revealKey };
    const current = payload.kind === "entries" ? targetAt(own, edges, event) : own;
    return { target: current, key: treeDropTargetKey(current) };
  }, []);

  const verdictFor = useCallback(
    (payload: Payload, current: TreeDropTarget): EntriesVerdict | null => {
      const routes = latest.current.store?.routes;
      return payload.kind === "files"
        ? (routes?.files?.verdict(current) ?? null)
        : (routes?.entries?.verdict(payload.drag, current) ?? null);
    },
    [],
  );

  const holding = useCallback((): string | null => {
    const currentStore = latest.current.store;
    return held.current && held.current.generation === currentStore?.generation()
      ? held.current.key
      : null;
  }, []);

  const release = useCallback(() => {
    const heldKey = holding();
    held.current = null;
    if (heldKey) latest.current.store?.leave(heldKey);
  }, [holding]);

  const show = useCallback(
    (
      event: DragEvent,
      payload: Payload,
      current: { target: TreeDropTarget | null; key: string },
      verdict?: EntriesVerdict,
    ) => {
      const currentStore = latest.current.store;
      if (!currentStore) return;
      const refused = verdict?.kind === "refuse";
      const position = current.target?.position;
      const over = { key: current.key, refused, position };
      if (holding() !== current.key) {
        release();
        held.current = { generation: currentStore.generation(), key: current.key };
        currentStore.enter(over, position ? undefined : latest.current.reveal);
      } else currentStore.relight(over);
      if (!verdict) return;
      showDragHint(current.key, verdict, event);
      if (refused) {
        event.dataTransfer.dropEffect = "none";
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = payload.kind === "files" ? "copy" : "move";
    },
    [holding, release],
  );

  const hover = useCallback(
    (event: DragEvent) => {
      const payload = claim(event);
      if (!payload) return;
      const current = resolve(event, payload);
      if (!current.target) {
        if (payload.kind === "entries" && latest.current.reveal) show(event, payload, current);
        return;
      }
      const verdict = verdictFor(payload, current.target);
      if (verdict) show(event, payload, current, verdict);
      else release();
    },
    [claim, resolve, verdictFor, show, release],
  );

  useEffect(() => release, [release]);

  const dropProps = useMemo<DropProps>(
    () => ({
      onDragEnter: hover,
      // A drag that began inside this target never fires `dragenter` here.
      onDragOver: hover,
      onDragLeave(event) {
        if (claim(event)) release();
      },
      onDrop(event) {
        const payload = claim(event);
        if (!payload) return;
        const { target: dropped } = resolve(event, payload);
        release();
        if (!dropped) return;
        const verdict = verdictFor(payload, dropped);
        if (!verdict || verdict.kind === "refuse") return;
        event.preventDefault();
        event.stopPropagation();
        const routes = latest.current.store?.routes;
        if (payload.kind === "files") routes?.files?.drop(dropped, captureDrop(event.dataTransfer));
        else routes?.entries?.drop(payload.drag, dropped, { x: event.clientX, y: event.clientY });
      },
    }),
    [hover, claim, resolve, verdictFor, release],
  );

  if (!store) return { dropProps: NO_PROPS, dropState: "idle", edge: null };
  return { dropProps, dropState, edge };
}

/** Prevents an unclaimed desktop file drop from navigating the browser away. */
export function useWindowDropGuard() {
  useEffect(() => {
    const guard = (event: globalThis.DragEvent) => {
      if (event.defaultPrevented) return;
      if (dragPayloadKind(Array.from(event.dataTransfer?.types ?? [])) !== "files") return;
      event.preventDefault();
      if (event.dataTransfer && event.type === "dragover") event.dataTransfer.dropEffect = "none";
    };
    window.addEventListener("dragover", guard);
    window.addEventListener("drop", guard);
    return () => {
      window.removeEventListener("dragover", guard);
      window.removeEventListener("drop", guard);
    };
  }, []);
}
