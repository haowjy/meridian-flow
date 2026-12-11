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
import { skillDragOf } from "@/features/project/context/entry-drag/skill-drag";
import { usePhoneShell } from "@/hooks/use-phone-shell";
import type { ComposerHandle, DroppedEntry, DroppedEntrySummary } from "./composer";

export type ChatPaneDropIntent =
  | { kind: "files" }
  | { kind: "entries"; summary: DroppedEntrySummary }
  | { kind: "skill"; slug: string };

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

function sameIntent(a: ChatPaneDropIntent | null, b: ChatPaneDropIntent | null): boolean {
  if (a === b) return true;
  if (!a || !b || a.kind !== b.kind) return false;
  if (a.kind === "files" && b.kind === "files") return true;
  if (a.kind === "skill" && b.kind === "skill") return a.slug === b.slug;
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
    if (!latest.current.active || event.defaultPrevented) return null;
    const skill = skillDragOf(event);
    if (skill) {
      return latest.current.composerRef.current?.canInsertSkill(skill.slug)
        ? { kind: "skill", slug: skill.slug }
        : null;
    }
    const payloadKind = dragPayloadKind(Array.from(event.dataTransfer.types));
    if (payloadKind === "files") return { kind: "files" };
    if (payloadKind === "entries") {
      // Let the composer editor's LandingExtension handle precise inline drop placement
      // when the pointer is directly over the editor, and ignore drags started inside it.
      if (insideComposerEditor(event)) return null;
      const composer = latest.current.composerRef.current;
      if (!composer || composer.isDraggingOwnContent()) return null;
      const drag = entryDragOf(event);
      if (!drag) return null;
      const summary = composer.describeEntries(drag.entries);
      if (!summary) return null;
      return { kind: "entries", summary };
    }
    return null;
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
        const next = resolveIntent(event);
        end();
        if (!next) return;
        event.preventDefault();
        if (next.kind === "files") {
          const entries = droppedEntries(event.dataTransfer);
          if (entries.length > 0) latest.current.composerRef.current?.attachFiles(entries);
          return;
        }
        if (next.kind === "skill") {
          latest.current.composerRef.current?.insertSkill(next.slug);
          return;
        }
        const drag = entryDragOf(event);
        if (drag && drag.entries.length > 0) {
          latest.current.composerRef.current?.insertEntries(drag.entries);
        }
      },
    }),
    [end, hover, resolveIntent],
  );

  return { intent, dropProps };
}
