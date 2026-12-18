import type { DocumentView } from "./document-view.js";
import { numberedView } from "./numbered-view.js";

type ResultView = Pick<DocumentView, "blockLine" | "grepExcerpt" | "labelList">;

const views: ReadonlyMap<string, ResultView> = new Map([[numberedView.name, numberedView]]);

export function documentViewForResult(name: string | undefined): ResultView {
  const view = views.get(name ?? numberedView.name);
  if (!view) throw new Error(`Unknown document view: ${name}`);
  return view;
}
