import type { Filetype, TrackedSchemaType } from "@meridian/contracts/protocol";
import type { DocChange, RoomDocs } from "@meridian/document-model";
import { readProseMirror } from "@meridian/loro-prosemirror";
import { documentNodes } from "@meridian/prosemirror-schema";
import { type EditorOptions, type Extensions, Node } from "@tiptap/core";
import Placeholder from "@tiptap/extension-placeholder";
import { Plugin, TextSelection } from "@tiptap/pm/state";
import type { EditorView } from "@tiptap/pm/view";
import StarterKit from "@tiptap/starter-kit";
import { BlockDragExtension } from "./blocks";
import { ChromeKernelExtension } from "./chrome";
import { COLLABORATION_CURSOR_COLORS, resolveCollaborationColor } from "./collaboration-colors";
import type { DocumentHistory } from "./editor-history";
import { AgentEditFlash } from "./extensions/agent-edit-flash";
import { AtReferenceExtension, type AtReferenceExtensionOptions } from "./extensions/at-reference";
import { AutoPairExtension } from "./extensions/auto-pair";
import { BlockIdExtension } from "./extensions/block-id";
import { CommentMark } from "./extensions/CommentMark";
import { CodeCursorExtension } from "./extensions/code-cursor";
import { getInlineCommentState, inlineCommentDisplayKey } from "./extensions/comment-conversion";
import { Frontmatter, FrontmatterEntry } from "./extensions/Frontmatter";
import { KeptExtension } from "./extensions/KeptExtension";
import { LoroSyncExtension } from "./extensions/loro-sync";
import { MarkdownAutoformatExtension } from "./extensions/MarkdownAutoformatExtension";
import { MarkdownLivePreviewExtension } from "./extensions/markdown-live-preview";
import {
  CommentBlock,
  InlineComment,
  MeridianCode,
  MeridianCodeBlockLowlight,
  MeridianEm,
  MeridianFigure,
  MeridianHardBreak,
  MeridianHorizontalRule,
  MeridianImage,
  MeridianJsxContainer,
  MeridianJsxLeaf,
  MeridianLink,
  MeridianParagraph,
  MeridianReference,
  MeridianStrong,
  MeridianTable,
  MeridianTableCell,
  MeridianTableHeader,
  MeridianTableRow,
} from "./extensions/meridian-extensions";
import { NestingExtension } from "./extensions/nesting";
import { PassageHighlightExtension } from "./extensions/PassageHighlightExtension";
import { PeerCarets } from "./extensions/peer-carets";
import { type ReferenceDropOptions, referenceDropDoor } from "./extensions/reference-drop";
import { ReviewChangesExtension } from "./extensions/review-changes/ReviewChangesExtension";
import { SelectionHighlightExtension } from "./extensions/selection-highlight";
import { SlashCommandExtension, type SlashCommandExtensionOptions } from "./extensions/slash";
import { type SourcePrefixFold, SourcePrefixFoldExtension } from "./extensions/source-prefix-fold";
import { TabKeymapExtension } from "./extensions/TabKeymapExtension";
import { UndoRedoKeymapExtension } from "./extensions/UndoRedoKeymapExtension";
import { FileDropExtension, fileDropDoor } from "./file-drop";
import { ImageIngressExtension } from "./images";
import type { DropDoor } from "./landing/drop-plan";
import { LandingExtension } from "./landing/LandingExtension";
import {
  LinkSurfaceExtension,
  WikilinkPasteExtension,
  type WikilinkPasteOptions,
} from "./links/editor";
import type { LocalPresenceFields, Peers } from "./local-presence";
import { common as lowlightCommon } from "./lowlight-common";
import { lowlight, lowlightAs, registerLowlightCommon } from "./lowlight-loader";
import { MarkdownClipboardExtension } from "./markdown-paste";
import { ObjectPhysicsExtension } from "./objects";
import { sanitizePastedHTML } from "./sanitize-paste";
import { editorSuggestionHost } from "./suggestion-host";
import { UploadPresenceExtension } from "./upload-presence";

registerLowlightCommon(lowlightCommon);

export type EditorUser = {
  accountId: string;
};

export type AssetRenderContext = {
  projectId?: string;
  owner?: string;
};

export type EditorCopy = {
  docs: RoomDocs;
  publish: (changes: readonly DocChange[]) => void;
};

export type CreateEditorExtensionsOptions = {
  copy: EditorCopy;
  history: DocumentHistory;
  schemaType?: TrackedSchemaType;
  filetype?: Filetype;
  fold?: () => SourcePrefixFold | null;
  livePreview?: () => boolean;
  /**
   * This client's presence, held by whatever decides when it is on the wire —
   * normally the `DocumentSession`'s (`local-presence.ts`).
   *
   * The editor's only reach into presence, deliberately. The caret's provider,
   * the peer list a cursor color is picked against, and the image-upload
   * announcement all come from here, so nothing assembled below can publish a
   * local field the session cannot suspend.
   */
  presence: LocalPresenceFields;
  user?: EditorUser;
  assetRenderContext?: AssetRenderContext;
  showCollaborationDecorations?: boolean;
  slashCommands?: SlashCommandExtensionOptions;
  atReferences?: AtReferenceExtensionOptions;
  referenceDrop?: ReferenceDropOptions;
  wikilinkPaste?: WikilinkPasteOptions;
};

export type CreateEditorConfigOptions = CreateEditorExtensionsOptions & {
  editable?: boolean;
  autofocus?: EditorOptions["autofocus"];
  placeholder?: string;
  editorProps?: EditorOptions["editorProps"];
};

/**
 * Chrome extension registration list — the append-only seam every surface
 * lane touches.
 *
 * One line per lane, in this order, and nothing else: a surface's behavior
 * lives in its own module and reaches the editor through the kernel's
 * registries (`getEditorChrome`, `registerObjectEngagement`), not through a
 * new configuration knob here.
 *
 * Order is precedence; the lanes that must outrank the rest, and undo above
 * them all, take their priority from `EXTENSION_PRIORITY`.
 */
const EDITOR_CHROME_EXTENSIONS: Extensions = [
  ChromeKernelExtension,
  ObjectPhysicsExtension,
  TabKeymapExtension,
  BlockDragExtension,
  LinkSurfaceExtension,
];

function pickCursorColor(peers: Peers): string {
  const taken = new Set<string>();
  for (const [, state] of peers.others()) {
    const color = (state.user as { color?: unknown } | undefined)?.color;
    if (typeof color === "string") taken.add(color);
  }
  const palette = COLLABORATION_CURSOR_COLORS.map(resolveCollaborationColor);
  return palette.find((color) => !taken.has(color)) ?? palette[0];
}

const STARTER_KIT_COLLAB_SAFETY_OPTIONS = {
  dropcursor: false,
  // Gapcursor is deliberately ABSENT from this list (absent = enabled): it is
  // display-only (no schema or wire impact) and it is the caret's only way
  // BELOW a trailing table (a click below it, ArrowDown out of its last cell,
  // Ctrl/Cmd+End) — without it a writer can reach the document end
  // and never type again (the trailing-table trap). The rest of this list is
  // off because the app supplies its own version or the session owns it (undo).
  link: false,
  listKeymap: false,
  trailingNode: false,
  underline: false,
  undoRedo: false,
} as const;

const DOCUMENT_STARTER_KIT_OPTIONS = {
  ...STARTER_KIT_COLLAB_SAFETY_OPTIONS,
  blockquote: false,
  bold: false,
  bulletList: false,
  code: false,
  codeBlock: false,
  document: false,
  hardBreak: false,
  heading: false,
  horizontalRule: false,
  italic: false,
  listItem: false,
  orderedList: false,
  paragraph: false,
} as const;

const ProseDocument = Node.create({
  name: "doc",
  topNode: true,
  content: documentNodes.doc.content,
});

const ComposerDocument = Node.create({
  name: "doc",
  topNode: true,
  content: "block+",
});

const CodeDocument = Node.create({
  name: "doc",
  topNode: true,
  content: "code_block",

  // The only block is the whole document, so no selection belongs at the doc
  // level: Ctrl+A would make paste split into paragraphs (a code-only doc keeps
  // the first) and typing replace the block, dropping its language and id.
  // Select-all becomes the text of the block instead. Tiptap's clearDocument
  // resets the block to defaults when the whole text goes, and a default
  // block has a new id, so every edit opts out of it.
  addProseMirrorPlugins() {
    return [
      new Plugin({
        filterTransaction(transaction) {
          transaction.setMeta("preventClearDocument", true);
          return true;
        },
        appendTransaction(_trs, _old, state) {
          const { $from, $to } = state.selection;
          if ($from.depth > 0 && $to.depth > 0) return null;
          return state.tr.setSelection(
            TextSelection.create(state.doc, 1, state.doc.content.size - 1),
          );
        },
      }),
    ];
  },
});

function createCollaborationExtensions({
  copy,
  history,
  presence,
  user,
  showCollaborationDecorations = true,
}: Pick<
  CreateEditorExtensionsOptions,
  "copy" | "history" | "presence" | "user" | "showCollaborationDecorations"
>): Extensions {
  const sync = LoroSyncExtension.configure({ copy, history });
  if (!showCollaborationDecorations) return [sync];
  return [
    sync,
    PeerCarets.configure({
      docs: copy.docs,
      presence,
      user: { accountId: user?.accountId ?? "", color: pickCursorColor(presence.peers) },
    }),
    AgentEditFlash,
  ];
}

export function createEditorExtensions({
  copy,
  history,
  schemaType = "document",
  filetype,
  fold,
  livePreview,
  presence,
  user,
  assetRenderContext,
  showCollaborationDecorations,
  slashCommands,
  atReferences,
  referenceDrop,
  wikilinkPaste,
}: CreateEditorExtensionsOptions): Extensions {
  const collaboration = createCollaborationExtensions({
    copy,
    history,
    presence,
    user,
    showCollaborationDecorations,
  });

  return [
    ...createStandaloneEditorExtensions({
      schemaType,
      filetype,
      assetRenderContext,
      slashCommands,
      atReferences,
      referenceDrop,
      wikilinkPaste,
    }),
    ...(schemaType === "code" && fold ? [SourcePrefixFoldExtension.configure({ fold })] : []),
    ...(schemaType === "code" && livePreview
      ? [MarkdownLivePreviewExtension.configure({ active: livePreview })]
      : []),
    ...collaboration,
    UndoRedoKeymapExtension.configure({ history }),
    KeptExtension,
    ...(schemaType === "document" ? [UploadPresenceExtension.configure({ presence })] : []),
  ];
}

export type CreateProseCoreOptions = {
  documentNode?: typeof ProseDocument;
  localHistory?: boolean;
  plainCodeBlock?: boolean;
  assetRenderContext?: AssetRenderContext;
  atReferences?: AtReferenceExtensionOptions;
  landing?: {
    entries?: DropDoor;
    files?: DropDoor;
    skill?: DropDoor;
  };
};

export function createProseCoreExtensions({
  documentNode = ProseDocument,
  localHistory = false,
  plainCodeBlock = false,
  assetRenderContext,
  atReferences,
  landing,
}: CreateProseCoreOptions = {}): Extensions {
  return [
    StarterKit.configure({
      ...DOCUMENT_STARTER_KIT_OPTIONS,
      undoRedo: localHistory ? {} : false,
    }),
    documentNode,
    MeridianStrong,
    MeridianEm,
    MeridianCode,
    CodeCursorExtension.configure({
      isHiddenComments: (state) => getInlineCommentState(state).display === "hidden",
      onExitComment: (tr, run) => {
        tr.setMeta(inlineCommentDisplayKey, { collapse: run.from });
      },
    }),
    MeridianLink,
    MeridianReference,
    NestingExtension,
    MeridianHardBreak,
    MeridianHorizontalRule,
    MeridianParagraph,
    MeridianCodeBlockLowlight.configure({ lowlight, plainView: plainCodeBlock }),
    MeridianTable,
    MeridianTableRow,
    MeridianTableHeader,
    MeridianTableCell,
    MeridianImage.configure({
      projectId: assetRenderContext?.projectId,
      owner: assetRenderContext?.owner,
    }),
    ...(atReferences
      ? [
          AtReferenceExtension.configure({
            ...atReferences,
            suggestionHost: (editor) => editorSuggestionHost(editor, "prose"),
          }),
        ]
      : []),
    MarkdownAutoformatExtension,
    AutoPairExtension,
    SelectionHighlightExtension,
    MarkdownClipboardExtension,
    ...(landing?.files ? [FileDropExtension] : []),
    ...(landing ? [LandingExtension.configure(landing)] : []),
  ];
}

export type CreateComposerExtensionsOptions = {
  atReferences?: AtReferenceExtensionOptions;
  landing?: CreateProseCoreOptions["landing"];
  extraExtensions?: Extensions;
};

export function createComposerEditorExtensions({
  atReferences,
  landing,
  extraExtensions = [],
}: CreateComposerExtensionsOptions = {}): Extensions {
  return [
    ...createProseCoreExtensions({
      documentNode: ComposerDocument,
      localHistory: true,
      plainCodeBlock: true,
      atReferences,
      landing,
    }),
    ChromeKernelExtension,
    LinkSurfaceExtension,
    ...extraExtensions,
  ];
}

export function createSanitizedEditorProps(
  editorProps?: EditorOptions["editorProps"],
): EditorOptions["editorProps"] {
  const callerTransformPastedHTML = editorProps?.transformPastedHTML;
  return {
    ...editorProps,
    transformPastedHTML: (html: string, view: EditorView) =>
      sanitizePastedHTML(callerTransformPastedHTML ? callerTransformPastedHTML(html, view) : html),
  };
}

export function createStandaloneEditorExtensions({
  schemaType = "document",
  filetype,
  assetRenderContext,
  slashCommands,
  atReferences,
  referenceDrop,
  wikilinkPaste,
}: Pick<
  CreateEditorExtensionsOptions,
  | "schemaType"
  | "filetype"
  | "assetRenderContext"
  | "slashCommands"
  | "atReferences"
  | "referenceDrop"
  | "wikilinkPaste"
> = {}): Extensions {
  if (schemaType === "code") {
    const codeLowlight = lowlightAs(filetype);
    return [
      StarterKit.configure(DOCUMENT_STARTER_KIT_OPTIONS),
      CodeDocument,
      BlockIdExtension,
      MeridianCodeBlockLowlight.configure({
        lowlight: codeLowlight,
        defaultLanguage: filetype ?? null,
      }),
      AutoPairExtension,
      LandingExtension,
    ];
  }
  return [
    ...createProseCoreExtensions({
      documentNode: ProseDocument,
      localHistory: false,
      plainCodeBlock: false,
      assetRenderContext,
      atReferences,
      landing: {
        entries: referenceDrop && referenceDropDoor(referenceDrop),
        files: fileDropDoor,
      },
    }),
    Frontmatter.configure({ projectId: assetRenderContext?.projectId }),
    FrontmatterEntry,
    BlockIdExtension,
    CommentMark,
    InlineComment,
    CommentBlock,
    MeridianJsxLeaf,
    MeridianJsxContainer,
    MeridianFigure.configure({
      projectId: assetRenderContext?.projectId,
      owner: assetRenderContext?.owner,
    }),
    ...(slashCommands
      ? [
          SlashCommandExtension.configure({
            ...slashCommands,
            suggestionHost: (editor) => editorSuggestionHost(editor, "prose"),
          }),
        ]
      : []),
    ...(wikilinkPaste ? [WikilinkPasteExtension.configure(wikilinkPaste)] : []),
    PassageHighlightExtension,
    ReviewChangesExtension,
    // The one door a picture comes in through — picker, drop, pasted file,
    // pasted address.
    ImageIngressExtension.configure({
      expectStatusCheck: Boolean(assetRenderContext?.projectId),
    }),
    ...EDITOR_CHROME_EXTENSIONS,
  ];
}

export function createEditorConfig({
  copy,
  history,
  schemaType,
  filetype,
  fold,
  livePreview,
  presence,
  user,
  assetRenderContext,
  showCollaborationDecorations,
  slashCommands,
  atReferences,
  referenceDrop,
  wikilinkPaste,
  editable = true,
  autofocus = false,
  placeholder,
  editorProps,
}: CreateEditorConfigOptions): Partial<EditorOptions> {
  const resolvedSchemaType = schemaType ?? "document";
  const sanitizedEditorProps = createSanitizedEditorProps(editorProps);

  return {
    extensions: [
      ...createEditorExtensions({
        copy,
        history,
        schemaType: resolvedSchemaType,
        filetype,
        fold,
        livePreview,
        presence,
        user,
        assetRenderContext,
        showCollaborationDecorations,
        slashCommands,
        atReferences,
        referenceDrop,
        wikilinkPaste,
      }),
      ...(placeholder ? [Placeholder.configure({ placeholder })] : []),
    ],
    onBeforeCreate: ({ editor }) => {
      editor.setOptions({ content: readProseMirror(copy.docs, editor.schema).toJSON() });
    },
    editable,
    autofocus,
    editorProps: sanitizedEditorProps,
  };
}
