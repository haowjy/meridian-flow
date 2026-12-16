import type { SlotDefinition } from "./types";

export const MAIN_PANE_MIN_PX = 320;

export const DESKTOP_PROJECT_SLOTS: SlotDefinition[] = [
  { id: "rail-l", className: "relative bg-chrome" },
  { id: "center", className: "chrome-field" },
  { id: "side", className: "relative bg-chrome" },
];

export const DESKTOP_GRID_TEMPLATE = {
  areas: '"rail-l left-resize center side-resize side"',
  columns: `var(--project-left-width) 0px minmax(0, 1fr) 0px min(var(--project-side-width), max(0px, calc(100% - var(--project-left-width) - ${MAIN_PANE_MIN_PX}px)))`,
};
