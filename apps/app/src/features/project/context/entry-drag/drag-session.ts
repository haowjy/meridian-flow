/**
 * The rows or skill being dragged right now. A browser hides a drag's data until the drop, so the
 * session is the data: targets decide from it, and the drag itself carries only Meridian's own
 * type, empty, so a target can tell the drag apart from the types alone. Writing surfaces turn
 * resolvable payloads into chips or mentions, while every other surface ignores or refuses the
 * drag rather than pasting stray text.
 */
import { MERIDIAN_ENTRIES_MIME, MERIDIAN_SKILL_MIME } from "@/core/editor/landing/drag-payload";
import type { DragEntry, DragSource, EntryDrag } from "./entry";

export type SkillDrag = { slug: string };

type DragSession<T> = {
  read(event: Pick<globalThis.DragEvent, "dataTransfer">): T | null;
  start(
    event: Pick<globalThis.DragEvent, "dataTransfer">,
    payload: T,
    preview: { label: string; count?: number },
  ): void;
};

function createDragSession<T>(
  mime: string,
  effectAllowed: DataTransfer["effectAllowed"],
): DragSession<T> {
  let active: T | null = null;
  const end = () => {
    active = null;
  };
  return {
    read: (event) => (event.dataTransfer?.types.includes(mime) ? active : null),
    start(event, payload, preview) {
      const transfer = event.dataTransfer;
      if (!transfer) return;
      active = payload;
      // An `<a>` carries its URL, and a drop on the window would navigate to it.
      transfer.clearData();
      transfer.effectAllowed = effectAllowed;
      transfer.setData(mime, "");
      setPreview(transfer, preview.label, preview.count);
      window.addEventListener("dragend", end, { once: true });
    },
  };
}

const entriesSession = createDragSession<EntryDrag>(MERIDIAN_ENTRIES_MIME, "copyMove");
const skillSession = createDragSession<SkillDrag>(MERIDIAN_SKILL_MIME, "copy");

export function entryDragOf(event: Pick<globalThis.DragEvent, "dataTransfer">): EntryDrag | null {
  return entriesSession.read(event);
}

export function startEntryDrag(
  event: Pick<globalThis.DragEvent, "dataTransfer">,
  entries: readonly DragEntry[],
  source: DragSource,
) {
  if (entries.length === 0) return;
  entriesSession.start(
    event,
    { entries, source },
    { label: entries[0]?.name ?? "", count: entries.length },
  );
}

export function skillDragOf(event: Pick<globalThis.DragEvent, "dataTransfer">): SkillDrag | null {
  return skillSession.read(event);
}

export function startSkillDrag(
  event: Pick<globalThis.DragEvent, "dataTransfer">,
  skill: SkillDrag,
) {
  if (!skill.slug) return;
  skillSession.start(event, skill, { label: `/${skill.slug}` });
}

function setPreview(transfer: DataTransfer, label: string, count = 1) {
  const chip = document.createElement("div");
  chip.className =
    "pointer-events-none fixed -top-96 left-0 flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-sm text-foreground shadow-float";
  const name = document.createElement("span");
  name.textContent = label;
  chip.append(name);
  if (count > 1) {
    const badge = document.createElement("span");
    badge.className = "rounded-full bg-ink-fill px-1.5 text-xs text-foreground";
    badge.textContent = `+${count - 1}`;
    chip.append(badge);
  }
  document.body.append(chip);
  transfer.setDragImage(chip, 12, 12);
  // The browser snapshots the element during dragstart; it is not needed after.
  requestAnimationFrame(() => chip.remove());
}
