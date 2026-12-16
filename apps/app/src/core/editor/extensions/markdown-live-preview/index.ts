import { type Editor, Extension } from "@tiptap/core";
import { type EditorState, Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";
import { foldedBodyStart } from "../source-prefix-fold";

const livePreviewKey = new PluginKey<{ focused: boolean; decorations: DecorationSet }>(
  "markdownLivePreview",
);

const HEADING_RE = /^(#{1,6})([ \t]+)(.*)$/;
const FENCE_RE = /^[ \t]{0,3}(`{3,}|~{3,})(.*)$/;
const BLOCKQUOTE_RE = /^([ \t]{0,3}>[ \t]?)(.*)$/;
const HR_RE = /^[ \t]{0,3}(?:(?:-[ \t]*){3,}|(?:\*[ \t]*){3,}|(?:_[ \t]*){3,})$/;
const UNORDERED_LIST_RE = /^([ \t]*)([-*+])([ \t]+)(.*)$/;
const ORDERED_LIST_RE = /^([ \t]*)(\d+\.)([ \t]+)(.*)$/;

function buildLineInlineDecorations(
  line: string,
  lineDocStart: number,
  active: boolean,
  out: Decoration[],
): void {
  const markClass = active ? "md-lp-syntax" : "md-lp-syntax-hidden";
  const hiddenRanges: Array<[number, number]> = [];
  const isCovered = (start: number, end: number) =>
    hiddenRanges.some(([a, b]) => start < b && end > a);

  // 1. Inline code spans first so Markdown marks inside code are not parsed.
  const codeRe = /(`+)([^`\n]+?)\1/g;
  for (let m = codeRe.exec(line); m !== null; m = codeRe.exec(line)) {
    const start = m.index;
    const end = start + m[0].length;
    const delimLen = m[1].length;
    hiddenRanges.push([start, end]);
    out.push(
      Decoration.inline(lineDocStart + start, lineDocStart + start + delimLen, {
        class: markClass,
      }),
      Decoration.inline(lineDocStart + start + delimLen, lineDocStart + end - delimLen, {
        class: "md-lp-inline-code",
      }),
      Decoration.inline(lineDocStart + end - delimLen, lineDocStart + end, {
        class: markClass,
      }),
    );
  }

  // 2. Markdown links: [label](url)
  const linkRe = /\[([^\]\n]+)\]\(([^)\n]+)\)/g;
  for (let m = linkRe.exec(line); m !== null; m = linkRe.exec(line)) {
    const start = m.index;
    const end = start + m[0].length;
    if (isCovered(start, end)) continue;
    const labelStart = start + 1;
    const labelEnd = labelStart + m[1].length;
    hiddenRanges.push([start, end]);
    out.push(
      Decoration.inline(lineDocStart + start, lineDocStart + labelStart, { class: markClass }),
      Decoration.inline(lineDocStart + labelStart, lineDocStart + labelEnd, {
        class: "md-lp-link",
      }),
      Decoration.inline(lineDocStart + labelEnd, lineDocStart + end, { class: markClass }),
    );
  }

  // 3. Bold + italic: ***text*** or ___text___
  const boldItalicRe = /(\*\*\*|___)(?=\S)(.+?)(?<=\S)\1/g;
  for (let m = boldItalicRe.exec(line); m !== null; m = boldItalicRe.exec(line)) {
    const start = m.index;
    const end = start + m[0].length;
    if (isCovered(start, end)) continue;
    hiddenRanges.push([start, end]);
    out.push(
      Decoration.inline(lineDocStart + start, lineDocStart + start + 3, { class: markClass }),
      Decoration.inline(lineDocStart + start + 3, lineDocStart + end - 3, {
        class: "md-lp-strong md-lp-em",
      }),
      Decoration.inline(lineDocStart + end - 3, lineDocStart + end, { class: markClass }),
    );
  }

  // 4. Bold: **text** or __text__
  const boldRe = /(\*\*|__)(?=\S)(.+?)(?<=\S)\1/g;
  for (let m = boldRe.exec(line); m !== null; m = boldRe.exec(line)) {
    const start = m.index;
    const end = start + m[0].length;
    if (isCovered(start, end)) continue;
    if (
      m[1] === "__" &&
      ((start > 0 && /\w/.test(line[start - 1])) || /\w/.test(line[end] ?? ""))
    ) {
      continue;
    }
    hiddenRanges.push([start, end]);
    out.push(
      Decoration.inline(lineDocStart + start, lineDocStart + start + 2, { class: markClass }),
      Decoration.inline(lineDocStart + start + 2, lineDocStart + end - 2, {
        class: "md-lp-strong",
      }),
      Decoration.inline(lineDocStart + end - 2, lineDocStart + end, { class: markClass }),
    );
  }

  // 5. Italic: *text* or _text_
  const italicRe = /(\*|_)(?=\S)(.+?)(?<=\S)\1/g;
  for (let m = italicRe.exec(line); m !== null; m = italicRe.exec(line)) {
    const start = m.index;
    const end = start + m[0].length;
    if (isCovered(start, end)) continue;
    if (m[1] === "_" && ((start > 0 && /\w/.test(line[start - 1])) || /\w/.test(line[end] ?? ""))) {
      continue;
    }
    hiddenRanges.push([start, end]);
    out.push(
      Decoration.inline(lineDocStart + start, lineDocStart + start + 1, { class: markClass }),
      Decoration.inline(lineDocStart + start + 1, lineDocStart + end - 1, {
        class: "md-lp-em",
      }),
      Decoration.inline(lineDocStart + end - 1, lineDocStart + end, { class: markClass }),
    );
  }

  // 6. Strikethrough: ~~text~~
  const strikeRe = /(~~)(?=\S)(.+?)(?<=\S)\1/g;
  for (let m = strikeRe.exec(line); m !== null; m = strikeRe.exec(line)) {
    const start = m.index;
    const end = start + m[0].length;
    if (isCovered(start, end)) continue;
    hiddenRanges.push([start, end]);
    out.push(
      Decoration.inline(lineDocStart + start, lineDocStart + start + 2, { class: markClass }),
      Decoration.inline(lineDocStart + start + 2, lineDocStart + end - 2, {
        class: "md-lp-strike",
      }),
      Decoration.inline(lineDocStart + end - 2, lineDocStart + end, { class: markClass }),
    );
  }
}

function buildLivePreviewDecorations(
  state: EditorState,
  enabled: boolean,
  focused: boolean,
): DecorationSet {
  if (!enabled) return DecorationSet.empty;
  const node = state.doc.firstChild;
  if (node?.type.name !== "code_block") return DecorationSet.empty;

  const text = node.textContent;
  const bodyStart = foldedBodyStart(state);
  if (bodyStart >= text.length) return DecorationSet.empty;

  // ProseMirror pos = text offset + 1 inside the single code_block.
  const selFrom = state.selection.from - 1;
  const selTo = state.selection.to - 1;
  const decorations: Decoration[] = [];

  let offset = bodyStart;
  let inFence: string | null = null;

  while (offset <= text.length) {
    const nl = text.indexOf("\n", offset);
    const lineEnd = nl === -1 ? text.length : nl;
    const line = text.slice(offset, lineEnd);
    const lineDocStart = offset + 1;
    const lineDocEnd = lineEnd + 1;
    const lineActive = focused && selFrom <= lineEnd && selTo >= offset;

    const fenceMatch = FENCE_RE.exec(line);
    if (fenceMatch) {
      const marker = fenceMatch[1][0];
      if (inFence === null) {
        inFence = marker;
      } else if (inFence === marker) {
        inFence = null;
      }
      if (line.length > 0) {
        decorations.push(
          Decoration.inline(lineDocStart, lineDocEnd, {
            class: lineActive ? "md-lp-syntax md-lp-code-fence" : "md-lp-code-fence-hidden",
          }),
        );
      }
    } else if (inFence !== null) {
      if (line.length > 0) {
        decorations.push(
          Decoration.inline(lineDocStart, lineDocEnd, {
            class: "md-lp-code-line",
          }),
        );
      }
    } else if (line.length > 0) {
      const heading = HEADING_RE.exec(line);
      if (heading) {
        const level = heading[1].length;
        const prefixLen = heading[1].length + heading[2].length;
        decorations.push(
          Decoration.inline(lineDocStart, lineDocStart + prefixLen, {
            class: lineActive ? "md-lp-syntax" : "md-lp-syntax-hidden",
          }),
        );
        if (prefixLen < line.length) {
          decorations.push(
            Decoration.inline(lineDocStart + prefixLen, lineDocEnd, {
              class: `md-lp-h${level}`,
            }),
          );
          buildLineInlineDecorations(
            line.slice(prefixLen),
            lineDocStart + prefixLen,
            lineActive,
            decorations,
          );
        }
      } else if (HR_RE.test(line)) {
        decorations.push(
          Decoration.inline(lineDocStart, lineDocEnd, {
            class: lineActive ? "md-lp-syntax" : "md-lp-hr",
          }),
        );
      } else {
        const quote = BLOCKQUOTE_RE.exec(line);
        if (quote) {
          const prefixLen = quote[1].length;
          decorations.push(
            Decoration.inline(lineDocStart, lineDocStart + prefixLen, {
              class: lineActive ? "md-lp-syntax" : "md-lp-blockquote-mark",
            }),
          );
          if (prefixLen < line.length) {
            decorations.push(
              Decoration.inline(lineDocStart + prefixLen, lineDocEnd, {
                class: "md-lp-blockquote",
              }),
            );
            buildLineInlineDecorations(
              line.slice(prefixLen),
              lineDocStart + prefixLen,
              lineActive,
              decorations,
            );
          }
        } else {
          const ul = UNORDERED_LIST_RE.exec(line);
          const ol = ul ? null : ORDERED_LIST_RE.exec(line);
          if (ul) {
            const indentLen = ul[1].length;
            const bulletLen = ul[2].length;
            const contentOffset = indentLen + bulletLen + ul[3].length;
            decorations.push(
              Decoration.inline(lineDocStart + indentLen, lineDocStart + indentLen + bulletLen, {
                class: lineActive ? "md-lp-syntax" : "md-lp-bullet",
              }),
            );
            buildLineInlineDecorations(
              line.slice(contentOffset),
              lineDocStart + contentOffset,
              lineActive,
              decorations,
            );
          } else if (ol) {
            const indentLen = ol[1].length;
            const numLen = ol[2].length;
            const contentOffset = indentLen + numLen + ol[3].length;
            decorations.push(
              Decoration.inline(lineDocStart + indentLen, lineDocStart + indentLen + numLen, {
                class: "md-lp-ordered",
              }),
            );
            buildLineInlineDecorations(
              line.slice(contentOffset),
              lineDocStart + contentOffset,
              lineActive,
              decorations,
            );
          } else {
            buildLineInlineDecorations(line, lineDocStart, lineActive, decorations);
          }
        }
      }
    }

    if (nl === -1) break;
    offset = nl + 1;
  }

  return DecorationSet.create(state.doc, decorations);
}

export const MarkdownLivePreviewExtension = Extension.create<{
  active: () => boolean;
}>({
  name: "markdownLivePreview",
  addOptions: () => ({ active: () => false }),

  addProseMirrorPlugins() {
    const isActive = this.options.active;
    return [
      new Plugin<{ focused: boolean; decorations: DecorationSet }>({
        key: livePreviewKey,
        state: {
          init: (_config, state) => ({
            focused: false,
            decorations: buildLivePreviewDecorations(state, isActive(), false),
          }),
          apply(tr, prev, _oldState, newState) {
            const meta = tr.getMeta(livePreviewKey) as
              | { focused?: boolean; refresh?: boolean }
              | undefined;
            const focused = meta?.focused ?? prev.focused;
            if (
              !tr.docChanged &&
              !tr.selectionSet &&
              meta?.focused === undefined &&
              !meta?.refresh
            ) {
              return prev;
            }
            return {
              focused,
              decorations: buildLivePreviewDecorations(newState, isActive(), focused),
            };
          },
        },
        props: {
          decorations: (state) => livePreviewKey.getState(state)?.decorations,
          handleDOMEvents: {
            focus: (view) => {
              const current = livePreviewKey.getState(view.state);
              if (current && !current.focused) {
                view.dispatch(view.state.tr.setMeta(livePreviewKey, { focused: true }));
              }
              return false;
            },
            blur: (view) => {
              const current = livePreviewKey.getState(view.state);
              if (current?.focused) {
                view.dispatch(view.state.tr.setMeta(livePreviewKey, { focused: false }));
              }
              return false;
            },
          },
        },
      }),
    ];
  },

  onCreate() {
    refreshMarkdownLivePreview(this.editor);
  },
});

export function refreshMarkdownLivePreview(editor: Editor): void {
  if (livePreviewKey.get(editor.state)) {
    editor.view.dispatch(editor.state.tr.setMeta(livePreviewKey, { refresh: true }));
  }
}
