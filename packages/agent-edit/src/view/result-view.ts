import type { DocumentView } from "./document-view.js";
import { hashlineFixedView } from "./hashline-fixed-view.js";
import { hashlineView } from "./hashline-view.js";
import { numberedView } from "./numbered-view.js";
import { plainView } from "./plain-view.js";

const views = new Map(
  [hashlineView, hashlineFixedView, numberedView, plainView].map((view) => [view.name, view]),
);

export function documentViewForResult(name: string | undefined): DocumentView {
  if (name === undefined) return hashlineView;
  const view = views.get(name);
  if (!view) throw new Error(`Unknown document view: ${name}`);
  return view;
}
