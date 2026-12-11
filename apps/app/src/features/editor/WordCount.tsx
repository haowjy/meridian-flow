import { plural } from "@lingui/core/macro";
import { countWords } from "@meridian/agent-edit/diff";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { useEffect, useState } from "react";
import { i18n } from "@/lib/i18n";

const COUNT_DELAY_MS = 300;

/** A newline between blocks, or the last word of one and the first of the next would count as one. */
function countRange(doc: Node, from: number, to: number): number {
  const first = doc.firstChild;
  const start = first?.type.name === "frontmatter" ? Math.max(from, first.nodeSize) : from;
  return start < to ? countWords(doc.textBetween(start, to, "\n")) : 0;
}

const countAll = (editor: Editor) => {
  const { doc } = editor.state;
  return countRange(doc, 0, doc.content.size);
};

const countSelected = (editor: Editor) => {
  const { doc, selection } = editor.state;
  let total = 0;
  for (const { $from, $to } of selection.ranges) {
    total += countRange(doc, $from.pos, $to.pos);
  }
  return total;
};

export function WordCount({ editor }: { editor: Editor }) {
  const [words, setWords] = useState(() => countAll(editor));
  const [selected, setSelected] = useState(0);

  useEffect(() => {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const onSelection = () => setSelected(countSelected(editor));
    const onTransaction = ({ transaction }: { transaction: { docChanged: boolean } }) => {
      if (!transaction.docChanged) return;
      onSelection();
      clearTimeout(timer);
      timer = setTimeout(() => setWords(countAll(editor)), COUNT_DELAY_MS);
    };
    setWords(countAll(editor));
    onSelection();
    editor.on("transaction", onTransaction);
    editor.on("selectionUpdate", onSelection);
    return () => {
      clearTimeout(timer);
      editor.off("transaction", onTransaction);
      editor.off("selectionUpdate", onSelection);
    };
  }, [editor]);

  if (!words) return null;
  const total = plural(words, { one: "# word", other: "# words" });
  return (
    <span className="tabular-nums">
      {selected ? `${new Intl.NumberFormat(i18n.locale).format(selected)} / ${total}` : total}
    </span>
  );
}
