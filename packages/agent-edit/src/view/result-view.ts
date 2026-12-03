import type { DocumentView } from "./document-view.js";
import { numberedView } from "./numbered-view.js";
import { grepExcerpt } from "./view-text.js";

type ResultView = Pick<DocumentView, "blockLine" | "grepExcerpt" | "labelList">;

const legacyHashline: ResultView = {
  grepExcerpt,
  blockLine(label, body, outline) {
    const line = body.includes("\n") ? `${label}|\n${body}` : `${label}|${body}`;
    return outline ? `${line}  #${outline.section ?? label}` : line;
  },
  labelList: (labels) => labels.join(", "),
};

const views: ReadonlyMap<string, ResultView> = new Map([
  ["hashline", legacyHashline],
  [numberedView.name, numberedView],
]);

export function documentViewForResult(name: string | undefined): ResultView {
  const view = views.get(name ?? "hashline");
  if (!view) throw new Error(`Unknown document view: ${name}`);
  return view;
}
