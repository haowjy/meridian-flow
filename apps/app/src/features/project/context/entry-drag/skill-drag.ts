import { MERIDIAN_SKILL_MIME } from "@/core/editor/landing/drag-payload";

export type SkillDrag = { slug: string };

let active: SkillDrag | null = null;

export function skillDragOf(event: Pick<globalThis.DragEvent, "dataTransfer">): SkillDrag | null {
  return event.dataTransfer?.types.includes(MERIDIAN_SKILL_MIME) ? active : null;
}

export function startSkillDrag(
  event: Pick<globalThis.DragEvent, "dataTransfer">,
  skill: SkillDrag,
) {
  const transfer = event.dataTransfer;
  if (!transfer || !skill.slug) return;
  active = skill;
  transfer.clearData();
  transfer.effectAllowed = "copy";
  transfer.setData(MERIDIAN_SKILL_MIME, "");
  setPreview(transfer, skill.slug);
  window.addEventListener("dragend", endSkillDrag, { once: true });
}

function endSkillDrag() {
  active = null;
}

function setPreview(transfer: DataTransfer, slug: string) {
  const chip = document.createElement("div");
  chip.className =
    "pointer-events-none fixed -top-96 left-0 flex items-center gap-1.5 rounded-md border border-border bg-card px-2.5 py-1.5 text-sm text-foreground shadow-float";
  chip.textContent = `/${slug}`;
  document.body.append(chip);
  transfer.setDragImage(chip, 12, 12);
  requestAnimationFrame(() => chip.remove());
}
