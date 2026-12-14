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
  useState,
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

const SPRING_MS = 600;

type Over = { key: string; refused: boolean; position?: ContextSiblingPosition };

type ScopeValue = {
  routes: TreeDropRoutes;
  over: Over | null;
  enter(over: Over, reveal: (() => void) | undefined): void;
  relight(over: Over): void;
  leave(key: string): void;
  generation(): number;
};

const ScopeContext = createContext<ScopeValue | null>(null);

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
  const [over, setOver] = useState<Over | null>(null);
  const counts = useRef(new Map<string, number>());
  const springs = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  const generation = useRef(0);

  const scope = useMemo(() => {
    const stopSpring = (key: string) => {
      const timer = springs.current.get(key);
      if (timer) clearTimeout(timer);
      springs.current.delete(key);
    };
    return {
      enter(over: Over, reveal: (() => void) | undefined) {
        const { key, refused } = over;
        counts.current.set(key, (counts.current.get(key) ?? 0) + 1);
        setOver(over);
        if (!refused && reveal && !springs.current.has(key))
          springs.current.set(
            key,
            setTimeout(() => {
              springs.current.delete(key);
              reveal();
            }, SPRING_MS),
          );
      },
      relight(over: Over) {
        setOver((current) =>
          current?.key === over.key && current.refused === over.refused ? current : over,
        );
        if (over.refused) stopSpring(over.key);
      },
      leave(key: string) {
        const next = (counts.current.get(key) ?? 0) - 1;
        if (next > 0) {
          counts.current.set(key, next);
          return;
        }
        counts.current.delete(key);
        stopSpring(key);
        clearDragHint(key);
        setOver((current) => (current?.key === key ? null : current));
      },
      end() {
        generation.current += 1;
        counts.current.clear();
        for (const timer of springs.current.values()) clearTimeout(timer);
        springs.current.clear();
        setOver(null);
      },
      generation: () => generation.current,
    };
  }, []);

  useEffect(() => {
    window.addEventListener("dragend", scope.end);
    window.addEventListener("drop", scope.end);
    return () => {
      window.removeEventListener("dragend", scope.end);
      window.removeEventListener("drop", scope.end);
      scope.end();
    };
  }, [scope]);

  const value = useMemo<ScopeValue>(() => ({ routes, over, ...scope }), [routes, over, scope]);
  return <ScopeContext.Provider value={value}>{children}</ScopeContext.Provider>;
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
  options: { reveal?: () => void; edges?: RowEdges } = {},
): { dropProps: DropProps; dropState: TreeDropState; edge: DropEdge | null } {
  const scope = useContext(ScopeContext);
  const key = "revealKey" in target ? target.revealKey : treeDropTargetKey(target);
  const held = useRef<{ generation: number; key: string } | null>(null);
  const latest = useRef({ target, scope, ...options });
  latest.current = { target, scope, ...options };

  const claim = useCallback((event: DragEvent): Payload | null => {
    if (!latest.current.scope || claimed.has(event.nativeEvent)) return null;
    const kind = dragPayloadKind(Array.from(event.dataTransfer?.types ?? []));
    if ((kind !== "entries" && kind !== "files") || !latest.current.scope.routes[kind]) return null;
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
      const routes = latest.current.scope?.routes;
      return payload.kind === "files"
        ? (routes?.files?.verdict(current) ?? null)
        : (routes?.entries?.verdict(payload.drag, current) ?? null);
    },
    [],
  );

  const holding = useCallback((): string | null => {
    const currentScope = latest.current.scope;
    return held.current && held.current.generation === currentScope?.generation()
      ? held.current.key
      : null;
  }, []);

  const release = useCallback(() => {
    const heldKey = holding();
    held.current = null;
    if (heldKey) latest.current.scope?.leave(heldKey);
  }, [holding]);

  const show = useCallback(
    (
      event: DragEvent,
      payload: Payload,
      current: { target: TreeDropTarget | null; key: string },
      verdict?: EntriesVerdict,
    ) => {
      const currentScope = latest.current.scope;
      if (!currentScope) return;
      const refused = verdict?.kind === "refuse";
      const position = current.target?.position;
      const over = { key: current.key, refused, position };
      if (holding() !== current.key) {
        release();
        held.current = { generation: currentScope.generation(), key: current.key };
        currentScope.enter(over, position ? undefined : latest.current.reveal);
      } else currentScope.relight(over);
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
        const routes = latest.current.scope?.routes;
        if (payload.kind === "files") routes?.files?.drop(dropped, captureDrop(event.dataTransfer));
        else routes?.entries?.drop(payload.drag, dropped, { x: event.clientX, y: event.clientY });
      },
    }),
    [hover, claim, resolve, verdictFor, release],
  );

  if (!scope) return { dropProps: NO_PROPS, dropState: "idle", edge: null };
  const over = scope.over;
  const lit = over?.key === key;
  const position = over && !over.refused ? over.position : undefined;
  const edge =
    position && "siblingId" in position && position.siblingId === options.edges?.siblingId
      ? (position.kind as DropEdge)
      : null;
  return {
    dropProps,
    dropState: !lit ? "idle" : over?.refused ? "refused" : "over",
    edge,
  };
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
