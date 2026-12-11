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
import { usePhoneShell } from "@/hooks/use-phone-shell";
import type { ComposerHandle, DroppedEntry } from "./composer";

export type ChatPaneDropKind = "files" | "entries";

export type ChatPaneDropProps = {
  onDragEnter: (event: DragEvent) => void;
  onDragOver: (event: DragEvent) => void;
  onDragLeave: (event: DragEvent) => void;
  onDrop: (event: DragEvent) => void;
};

export type ChatPaneDropState = {
  kind: ChatPaneDropKind | null;
  dropProps: ChatPaneDropProps;
};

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
  const [kind, setKind] = useState<ChatPaneDropKind | null>(null);
  const kindRef = useRef<ChatPaneDropKind | null>(null);
  kindRef.current = kind;
  const latest = useRef({ active, composerRef });
  latest.current = { active, composerRef };

  const end = useCallback(() => {
    setKind(null);
  }, []);

  useEffect(() => {
    if (!active) end();
  }, [active, end]);

  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if (event.key === "Escape" && kindRef.current !== null) end();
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

  const resolveKind = useCallback((event: DragEvent): ChatPaneDropKind | null => {
    if (!latest.current.active || event.defaultPrevented) return null;
    const payloadKind = dragPayloadKind(Array.from(event.dataTransfer.types));
    if (payloadKind === "files") return "files";
    if (payloadKind === "entries") {
      // Let the composer editor's LandingExtension handle precise inline drop placement
      // when the pointer is directly over the editor, and ignore drags started inside it.
      if (insideComposerEditor(event)) return null;
      const composer = latest.current.composerRef.current;
      if (!composer || composer.isDraggingOwnContent()) return null;
      const drag = entryDragOf(event);
      if (!drag || !composer.canInsertEntries(drag.entries)) return null;
      return "entries";
    }
    return null;
  }, []);

  const hover = useCallback(
    (event: DragEvent) => {
      const next = resolveKind(event);
      if (!next) {
        if (kindRef.current !== null) end();
        return;
      }
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      setKind(next);
    },
    [end, resolveKind],
  );

  const dropProps = useMemo<ChatPaneDropProps>(
    () => ({
      onDragEnter: hover,
      onDragOver: hover,
      onDragLeave(event) {
        if (kindRef.current === null) return;
        // Safari gives no relatedTarget on dragleave, so don't count enter/leave pairs
        const to = event.relatedTarget;
        if (to instanceof Node && event.currentTarget.contains(to)) return;
        end();
      },
      onDrop(event) {
        const next = resolveKind(event);
        end();
        if (!next) return;
        event.preventDefault();
        if (next === "files") {
          const entries = droppedEntries(event.dataTransfer);
          if (entries.length > 0) latest.current.composerRef.current?.attachFiles(entries);
          return;
        }
        const drag = entryDragOf(event);
        if (drag && drag.entries.length > 0) {
          latest.current.composerRef.current?.insertEntries(drag.entries);
        }
      },
    }),
    [end, hover, resolveKind],
  );

  return { kind, dropProps };
}
