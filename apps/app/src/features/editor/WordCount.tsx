import { plural } from "@lingui/core/macro";
import { countWords } from "@meridian/agent-edit/diff";
import type { Editor } from "@tiptap/core";
import type { Node } from "@tiptap/pm/model";
import { useEffect, useState } from "react";
import { i18n } from "@/lib/i18n";

const COUNT_DELAY_MS = 300;

/** A newline between blocks, or the last word of one and the first of the next would count as one. */
function countRange(doc: Node, from: number, to: number): number {
  if (from >= to) return 0;
  let total = 0;
  doc.nodesBetween(from, to, (node, pos) => {
    if (node.type.name === "frontmatter" || node.type.name === "comment_block") return false;
    if (!node.isTextblock) return true;
    const start = Math.max(from, pos + 1);
    const end = Math.min(to, pos + node.nodeSize - 1);
    if (start < end) {
      let text = "";
      doc.nodesBetween(start, end, (child, childPos) => {
        if (child === node) return true;
        if (child.isText) {
          if (child.marks.some((mark) => mark.type.name === "inline_comment")) return false;
          const sliceFrom = Math.max(0, start - childPos);
          const sliceTo = Math.min(child.nodeSize, end - childPos);
          text += (child.text ?? "").slice(sliceFrom, sliceTo);
        } else if (child.type.name === "hard_break") {
          text += "\n";
        } else if (child.isLeaf) {
          text += child.type.spec.leafText?.(child) ?? "";
        }
        return false;
      });
      total += countWords(text);
    }
    return false;
  });
  return total;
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
