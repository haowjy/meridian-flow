import type { DocumentView } from "./document-view.js";
import { hashlineView } from "./hashline-view.js";

const views = new Map([hashlineView].map((view) => [view.name, view]));

export function documentViewForResult(name: string | undefined): DocumentView {
  if (name === undefined) return hashlineView;
  const view = views.get(name);
  if (!view) throw new Error(`Unknown document view: ${name}`);
  return view;
}
