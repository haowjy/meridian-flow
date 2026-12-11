import {
  type DragEvent,
  type RefObject,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { dragPayloadKind } from "@/core/editor/landing/drag-payload";
import { entryDragOf } from "@/features/project/context/entry-drag/drag-session";
import type { DragEntry } from "@/features/project/context/entry-drag/entry";
import { usePhoneShell } from "@/hooks/use-phone-shell";
import type { ComposerHandle, DroppedEntry } from "./composer";

export type DroppedEntrySummary = {
  kind: "document" | "folder" | "asset" | "mixed";
  count: number;
};

export type ChatPaneDropIntent =
  | { kind: "files" }
  | { kind: "entries"; summary: DroppedEntrySummary }
  | { kind: "skill" };

export type ChatPaneDropProps = {
  onDragEnter: (event: DragEvent) => void;
  onDragOver: (event: DragEvent) => void;
  onDragLeave: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
};

export type ChatPaneDropState = {
  intent: ChatPaneDropIntent | null;
  dropProps: ChatPaneDropProps;
};

function summarizeEntries(entries: readonly DragEntry[]): DroppedEntrySummary | null {
  if (entries.length === 0) return null;
  let kind: DroppedEntrySummary["kind"] | null = null;
  for (const entry of entries) {
    kind = kind === null ? entry.kind : kind === entry.kind ? kind : "mixed";
  }
  return kind ? { kind, count: entries.length } : null;
}

function sameIntent(a: ChatPaneDropIntent | null, b: ChatPaneDropIntent | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "files" || a.kind === "skill") return true;
  return (
    a.kind === "entries" &&
    b.kind === "entries" &&
    a.summary.kind === b.summary.kind &&
    a.summary.count === b.summary.count
  );
}

// DataTransfer is emptied after the drop handler returns; read it synchronously
function droppedEntries(transfer: DataTransfer): DroppedEntry[] {
  const entries: DroppedEntry[] = [];
  for (const item of Array.from(transfer.items)) {
    if (item.kind !== "file") continue;
    const entry = item.webkitGetAsEntry?.();
    if (entry?.isDirectory) entries.push({ kind: "folder", name: entry.name });
    else {
      const file = item.getAsFile();
      if (file) entries.push({ kind: "file", file });
    }
  }
  if (entries.length === 0 && transfer.files.length > 0) {
    for (const file of Array.from(transfer.files)) {
      entries.push({ kind: "file", file });
    }
  }
  return entries;
}

function insideComposerEditor(event: DragEvent): boolean {
  return event.target instanceof Element && event.target.closest(".ProseMirror") !== null;
}

export function useChatPaneDrop({
  enabled,
  composerRef,
}: {
  enabled: boolean;
  composerRef: RefObject<ComposerHandle | null>;
}): ChatPaneDropState {
  const phone = usePhoneShell();
  const active = enabled && phone === false;
  const [intent, setIntent] = useState<ChatPaneDropIntent | null>(null);
  const intentRef = useRef<ChatPaneDropIntent | null>(null);
  intentRef.current = intent;
  const latest = useRef({ active, composerRef });
  latest.current = { active, composerRef };

  const end = useCallback(() => {
    setIntent((current) => (current === null ? current : null));
  }, []);

  useEffect(() => {
    if (!active) end();
  }, [active, end]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && intentRef.current !== null) end();
    };
    window.addEventListener("dragend", end);
    window.addEventListener("drop", end);
    window.addEventListener("keydown", onKeyDown, true);
    return () => {
      window.removeEventListener("dragend", end);
      window.removeEventListener("drop", end);
      window.removeEventListener("keydown", onKeyDown, true);
      end();
    };
  }, [end]);

  const resolveIntent = useCallback((event: DragEvent): ChatPaneDropIntent | null => {
    if (!latest.current.active) return null;
    const payloadKind = dragPayloadKind(Array.from(event.dataTransfer.types));
    // ProseMirror calls preventDefault() on dragover over contenteditable, so handle
    // desktop files before checking defaultPrevented — ChatSurface owns file drops everywhere.
    if (payloadKind === "files") return { kind: "files" };
    if (event.defaultPrevented) return null;
    if (payloadKind !== "entries" && payloadKind !== "skill") return null;
    // Let the composer editor's LandingExtension handle precise inline drop placement
    // when the pointer is directly over the editor.
    if (insideComposerEditor(event)) return null;
    const composer = latest.current.composerRef.current;
    if (!composer || !composer.dropAtCaret(event.nativeEvent, "drag")) return null;
    if (payloadKind === "skill") return { kind: "skill" };
    const drag = entryDragOf(event);
    const summary = drag ? summarizeEntries(drag.entries) : null;
    return summary ? { kind: "entries", summary } : null;
  }, []);

  const hover = useCallback(
    (event: DragEvent) => {
      const next = resolveIntent(event);
      if (!next) {
        if (intentRef.current !== null) end();
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setIntent((current) => (sameIntent(current, next) ? current : next));
    },
    [end, resolveIntent],
  );

  const dropProps = useMemo<ChatPaneDropProps>(
    () => ({
      onDragEnter: hover,
      onDragOver: hover,
      onDragLeave(event) {
        if (intentRef.current === null) return;
        // Safari gives no relatedTarget on dragleave, so don't count enter/leave pairs
        const to = event.relatedTarget;
        if (to instanceof Node && event.currentTarget.contains(to)) return;
        end();
      },
      onDrop(event) {
        end();
        if (!latest.current.active) return;
        const payloadKind = dragPayloadKind(Array.from(event.dataTransfer.types));
        if (payloadKind === "files") {
          event.preventDefault();
          const entries = droppedEntries(event.dataTransfer);
          if (entries.length > 0) latest.current.composerRef.current?.attachFiles(entries);
          return;
        }
        if (event.defaultPrevented) return;
        if (payloadKind !== "entries" && payloadKind !== "skill") return;
        if (insideComposerEditor(event)) return;
        if (latest.current.composerRef.current?.dropAtCaret(event.nativeEvent, "drop")) {
          event.preventDefault();
        }
      },
    }),
    [end, hover, resolveIntent],
  );

  return { intent, dropProps };
}
