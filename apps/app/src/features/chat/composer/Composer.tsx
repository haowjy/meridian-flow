import { t } from "@lingui/core/macro";
import { parseToolAddress } from "@meridian/contracts/address";
import { readSegment, type UploadIntakeResult } from "@meridian/contracts/protocol";
import { imageCapable } from "@meridian/thread-client";
import { TextSelection } from "@tiptap/pm/state";
import { type Editor, EditorContent, ReactNodeViewRenderer } from "@tiptap/react";
import { ArrowUp, Paperclip } from "lucide-react";
import {
  forwardRef,
  type ReactNode,
  useEffect,
  useId,
  useImperativeHandle,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  type ComposerDraftChange,
  type ComposerDraftSnapshot,
  type ComposerPendingUploadAttrs,
  ComposerSkillNode,
  type ComposerSubmitEnvelope,
  ComposerUploadNode,
  composerReferenceContent,
  composerSkillContent,
  pickedReferenceAttrs,
  plainComposerDoc,
  serializeComposerDraft,
  serializeComposerText,
} from "@/client/chat-submissions/composer-document";
import { FailureCard } from "@/components/app/FailureCard";
import { IconButton } from "@/components/ui/icon-button";
import type { DocumentReference, StableReferenceAuthority } from "@/core/completion";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import { placeNodes, type ReferenceDropEntry } from "@/core/editor/extensions/reference-drop";
import { editorSuggestionHost } from "@/core/editor/suggestion-host";
import { uploads } from "@/core/uploads/upload-store";
import { joinMain } from "@/features/editor/focus-on-open";
import { AtReferenceMenu } from "@/features/editor/surfaces/link/AtReferenceMenu";
import { useOptionalPanePlace } from "@/features/project/pane-place";
import { useOpenPlacedDocument } from "@/features/project/review-launch";
import { cn } from "@/lib/utils";
import {
  ComposerAttachmentTray,
  ComposerUploadChipView,
  isUploadUri,
  promoteLocalUploadPreview,
  registerLocalUploadPreview,
} from "../attachments";
import { ComposerSkillAtom } from "./ComposerSkillAtom";
import { ConnectionLine } from "./ConnectionLine";
import {
  type ComposerAvailableSkill,
  type ComposerChatCommand,
  ComposerCommandExtension,
  ComposerCommandMenu,
  composerChatCommandItems,
  composerSkillCommandItems,
  matchComposerChatCommand,
} from "./command";
import { useComposerPlaceholder } from "./placeholders";
import {
  ComposerExpandButton,
  composerReferenceNode,
  useComposerEditor,
} from "./useComposerEditor";

export type DroppedEntry = { kind: "file"; file: File } | { kind: "folder"; name: string };

export type DroppedEntrySummary = {
  kind: "document" | "folder" | "asset" | "mixed";
  count: number;
};

export type ComposerUploadScope = { kind: "chat"; projectId: string; chatId: string };

function authorityForUpload(
  scope: ComposerUploadScope,
  uri: UploadIntakeResult["uri"],
): StableReferenceAuthority {
  const parsed = parseToolAddress(uri);
  return {
    kind: "chat",
    projectId: scope.projectId,
    chatId: scope.chatId,
    chatRef: parsed?.mount.kind === "uploads" ? (parsed.mount.chatRef ?? null) : null,
  };
}

function uploadChips(editor: Editor): Map<string, number> {
  const chips = new Map<string, number>();
  editor.state.doc.descendants((node, pos) => {
    if (node.type.name === "composerUpload")
      chips.set((node.attrs.upload as ComposerPendingUploadAttrs).intakeId, pos);
  });
  return chips;
}

function uploadLabel(uri: UploadIntakeResult["uri"], fallback: string): string {
  const parsed = parseToolAddress(uri);
  if (!parsed) return fallback;
  const name = readSegment(parsed.path.split("/").at(-1) ?? "").name;
  return name || fallback;
}
export type ComposerUploadPort = Readonly<{
  intake: (input: {
    file: File;
    intakeId: string;
    scope: ComposerUploadScope;
    signal: AbortSignal;
    onProgress?: (percent: number | null) => void;
  }) => Promise<UploadIntakeResult>;
}>;

export type ComposerProps = {
  initialDraft?: ComposerDraftSnapshot | null;
  externalChange?: { seq: number; draft: ComposerDraftSnapshot | null };
  onSubmit: (envelope: ComposerSubmitEnvelope) => Promise<boolean>;
  onOpenReference?: (reference: DocumentReference) => void;
  onDraftChange?: (change: ComposerDraftChange) => void;
  onStop?: () => void;
  running?: boolean;
  stopStatus?: "idle" | "pending" | "stopping" | "failed";
  placeholder?: string;
  autoFocus?: boolean;
  toolbarLeft?: ReactNode;
  submitDisabled?: boolean;
  busy?: boolean;
  submitDisabledReason?: string;
  uploadScope?: ComposerUploadScope;
  uploadPort?: ComposerUploadPort;
  referenceCatalog?: ReferenceBrowserCatalog | null;
  availableSkills?: readonly ComposerAvailableSkill[] | null;
  commands?: readonly ComposerChatCommand[] | null;
  cards?: ReactNode;
  attached?: ReactNode;
  takeover?: ReactNode;
  askOpen?: boolean;
  onComposerMutate?: () => void;
};
export type ComposerHandle = {
  focus: () => void;
  insertReference: (reference: DocumentReference, fileKind: "document" | "asset") => void;
  describeEntries: (entries: readonly ReferenceDropEntry[]) => DroppedEntrySummary | null;
  insertEntries: (entries: readonly ReferenceDropEntry[]) => boolean;
  canInsertSkill: (slug: string) => boolean;
  insertSkill: (slug: string) => boolean;
  isDraggingOwnContent: () => boolean;
  attachFiles: (entries: readonly DroppedEntry[]) => void;
  getDraft: () => string;
  hasContent: () => boolean;
  snapshot: () => ComposerDraftSnapshot;
  appendText: (text: string) => void;
};

export const Composer = forwardRef<ComposerHandle, ComposerProps>(function Composer(props, ref) {
  const {
    onSubmit,
    onDraftChange,
    onStop,
    running = false,
    stopStatus = "idle",
    placeholder,
    autoFocus = true,
    toolbarLeft,
    submitDisabled = false,
    busy = false,
    submitDisabledReason,
    uploadScope,
    uploadPort,
    referenceCatalog = null,
    availableSkills = null,
    commands = null,
    cards,
    attached,
    takeover,
    askOpen = false,
    onComposerMutate,
  } = props;
  const referenceCatalogRef = useRef(referenceCatalog);
  referenceCatalogRef.current = referenceCatalog;
  const onComposerMutateRef = useRef(onComposerMutate);
  onComposerMutateRef.current = onComposerMutate;
  const rotatingPlaceholder = useComposerPlaceholder(running);
  const regionRef = useRef<HTMLDivElement>(null);
  const appliedChange = useRef(props.externalChange?.seq);
  const inFlight = useRef<ComposerSubmitEnvelope | null>(null);
  const mountedRef = useRef(true);
  const scopeRef = useRef(uploadScope);
  scopeRef.current = uploadScope;
  const availableSkillsRef = useRef(availableSkills);
  availableSkillsRef.current = availableSkills;
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  const resolvedUploadPort = uploadPort;
  const openPlacedDocument = useOpenPlacedDocument(uploadScope?.projectId);
  const openReference = (reference: DocumentReference) => {
    if (isUploadUri(reference.uri) && uploadScope) {
      void openPlacedDocument(reference.documentId, {
        uri: reference.uri,
        chatId:
          reference.authority.kind === "chat" && reference.authority.chatId
            ? reference.authority.chatId
            : uploadScope.chatId,
      });
      return;
    }
    props.onOpenReference?.(reference);
  };
  const [holder] = useState(() => crypto.randomUUID());
  const [submitFailure, setSubmitFailure] = useState(false);
  const disabledReasonId = useId();
  const fileRef = useRef<HTMLInputElement>(null);

  const chatExtensions = useMemo(
    () => [
      ComposerSkillNode.extend({
        addNodeView: () =>
          ReactNodeViewRenderer(ComposerSkillAtom, {
            attrs: { "data-link-chip-slot": "", "data-drag-handle": "" },
            update: ({ oldNode, newNode }) => oldNode.eq(newNode),
          }),
      }),
      ComposerUploadNode.extend({
        addNodeView: () =>
          ReactNodeViewRenderer(ComposerUploadChipView, {
            attrs: { "data-link-chip-slot": "", "data-drag-handle": "" },
            update: ({ oldNode, newNode }) => oldNode.eq(newNode),
          }),
      }),
      ComposerCommandExtension.configure({
        catalog: () => {
          const skills = availableSkillsRef.current;
          const chatCommands = commandsRef.current ?? [];
          if (!skills && chatCommands.length === 0) return null;
          return {
            menuLabel: t`Commands`,
            groupLabels: { skills: t`Skills`, chat: t`Chat` },
            items: [
              ...composerSkillCommandItems(skills ?? []),
              ...composerChatCommandItems(chatCommands),
            ],
            runCommand: (slug) =>
              commandsRef.current?.find((command) => command.slug === slug)?.run(null),
          };
        },
        suggestionHost: (current) => editorSuggestionHost(current, "prose"),
      }),
    ],
    [],
  );

  const {
    editor,
    editorEmpty,
    hasContent,
    readHasContent,
    snapshot,
    clear,
    runSilent,
    expanded,
    setExpanded,
    multiline,
    focusFromFrame,
  } = useComposerEditor({
    initialDraft: props.initialDraft,
    referenceCatalog,
    onOpenReference: props.onOpenReference ? openReference : undefined,
    onDraftChange,
    onDocChange: () => setSubmitFailure(false),
    onSubmit: () => void submit(),
    ariaLabel: t`Message`,
    editorClassName:
      "composer-input min-h-10 max-h-60 overflow-y-auto px-[var(--chat-space-inline)] py-[var(--chat-space-inline)] outline-none",
    // Autofocus must be false, not true; undefined keeps Tiptap's restored selection
    autoFocus: autoFocus ? undefined : false,
    extraExtensions: chatExtensions,
  });
  const inMain = useOptionalPanePlace() === "main";
  useEffect(() => {
    if (inMain && editor && !editor.isDestroyed) return joinMain(editor.view.dom, { text: true });
  }, [editor, inMain]);
  const external = props.externalChange;
  useLayoutEffect(() => {
    if (!editor || !external || external.seq === appliedChange.current) return;
    appliedChange.current = external.seq;
    const { draft } = external;
    queueMicrotask(() => {
      if (editor.isDestroyed) return;
      const { state } = editor;
      const next = editor.schema.nodeFromJSON(
        draft?.doc ?? { type: "doc", content: [{ type: "paragraph" }] },
      );
      const grew = next.content.size - state.doc.content.size;
      const above = grew > 0 && next.content.cut(grew).eq(state.doc.content);
      const tr = state.tr.setMeta("addToHistory", false);
      if (above) tr.insert(0, next.content.cut(0, grew));
      else tr.replaceWith(0, state.doc.content.size, next.content);
      if (draft && !(above && editor.isFocused))
        tr.setSelection(TextSelection.create(tr.doc, draft.selection.anchor, draft.selection.head));
      runSilent(() => editor.view.dispatch(tr), draft?.revision);
      const active = document.activeElement;
      const focusFree =
        !active || active === document.body || !!regionRef.current?.contains(active);
      if (draft && !editor.isFocused && focusFree) {
        editor.commands.focus("end", { scrollIntoView: false });
      }
    });
  }, [editor, external, runSilent]);
  useImperativeHandle(
    ref,
    () => ({
      focus: () => {
        if (!editor || editor.isDestroyed) return;
        editor.commands.focus(undefined, { scrollIntoView: false });
      },
      insertReference: (reference, fileKind) => {
        if (!editor || editor.isDestroyed) return;
        const revealing = Boolean(onComposerMutateRef.current);
        onComposerMutateRef.current?.();
        editor
          .chain()
          .focus()
          .insertContent(composerReferenceContent(pickedReferenceAttrs(reference, fileKind)))
          .run();
        if (revealing) {
          requestAnimationFrame(() => {
            if (!editor.isDestroyed) editor.commands.focus();
          });
        }
      },
      describeEntries: (entries) => {
        const catalog = referenceCatalogRef.current;
        if (!editor || editor.isDestroyed || !catalog || entries.length === 0) return null;
        if (editor.view.dragging) return null;
        let kind: DroppedEntrySummary["kind"] | null = null;
        for (const entry of entries) {
          const row = catalog.resolveReference(entry.ref);
          if (!row) return null;
          const next: DroppedEntrySummary["kind"] =
            row.kind === "folder-mention"
              ? "folder"
              : row.fileKind === "document"
                ? "document"
                : "asset";
          kind = kind === null ? next : kind === next ? kind : "mixed";
        }
        return kind ? { kind, count: entries.length } : null;
      },
      insertEntries: (entries) => {
        const catalog = referenceCatalogRef.current;
        if (!editor || editor.isDestroyed || !catalog || entries.length === 0) return false;
        const nodes = entries.map((entry) => {
          const row = catalog.resolveReference(entry.ref);
          return row ? composerReferenceNode(editor.state.schema, row) : null;
        });
        if (nodes.some((node) => node === null)) return false;
        const placed = placeNodes(
          editor.view,
          { kind: "inline", pos: editor.state.selection.from },
          nodes.filter((node) => node !== null),
        );
        if (!placed) return false;
        onComposerMutateRef.current?.();
        placed.commit(editor.view);
        return true;
      },
      canInsertSkill: (slug) =>
        Boolean(
          editor &&
            !editor.isDestroyed &&
            availableSkillsRef.current?.some((skill) => skill.slug === slug),
        ),
      insertSkill: (slug) => {
        if (!editor || editor.isDestroyed) return false;
        const skill = availableSkillsRef.current?.find((candidate) => candidate.slug === slug);
        if (!skill) return false;
        const node = editor.state.schema.nodeFromJSON(
          composerSkillContent({
            slug: skill.slug,
            name: skill.name,
            description: skill.description,
          }),
        );
        const placed = placeNodes(
          editor.view,
          { kind: "inline", pos: editor.state.selection.from },
          [node],
        );
        if (!placed) return false;
        onComposerMutateRef.current?.();
        placed.commit(editor.view);
        return true;
      },
      isDraggingOwnContent: () => Boolean(editor && !editor.isDestroyed && editor.view.dragging),
      attachFiles: (entries) => attachFilesRef.current(entries),
      getDraft: () =>
        editor && !editor.isDestroyed ? serializeComposerText(editor.getJSON()) : "",
      hasContent: readHasContent,
      snapshot,
      appendText: (text) => {
        if (!editor || editor.isDestroyed || !text) return;
        const [paragraph] = plainComposerDoc(text).content ?? [];
        if (!paragraph) return;
        if (readHasContent())
          editor.commands.insertContentAt(editor.state.doc.content.size, paragraph);
        else editor.commands.setContent({ type: "doc", content: [paragraph] });
      },
    }),
    [editor, readHasContent, snapshot],
  );
  const [uploadsHeld, setUploadsHeld] = useState<"sending" | "failed" | null>(null);
  useEffect(() => {
    if (!editor) return;
    const watch = uploads.watch(holder, () => new Set(uploadChips(editor).keys()));
    const sync = () => {
      const states = [...uploadChips(editor).keys()].map(
        (id) => uploads.read(id)?.kind ?? "failed",
      );
      setUploadsHeld(
        states.includes("uploading") ? "sending" : states.includes("failed") ? "failed" : null,
      );
    };
    const changed = () => {
      watch.changed();
      sync();
    };
    editor.on("update", changed);
    const unsubscribe = uploads.subscribe(sync);
    return () => {
      editor.off("update", changed);
      unsubscribe();
      watch.release();
      uploads.discardHeld(holder);
    };
  }, [editor, holder]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function submit() {
    if (!editor || submitDisabled || uploadsHeld || inFlight.current || !readHasContent()) return;
    const draft = snapshot();
    const envelope = serializeComposerDraft(draft.doc, draft.revision, draft.selection);
    const verb = matchComposerChatCommand(envelope.text, commandsRef.current ?? []);
    if (verb) {
      setSubmitFailure(false);
      clear();
      verb.command.run(verb.instructions);
      editor.commands.focus(undefined, { scrollIntoView: false });
      return;
    }
    inFlight.current = envelope;
    const recorded = await Promise.resolve(onSubmit(envelope)).catch(() => false);
    inFlight.current = null;
    if (!mountedRef.current || editor.isDestroyed) return;
    setSubmitFailure(!recorded);
    if (recorded) {
      clear({ ifRevision: envelope.acceptedRevision, suppressDraftChange: true });
    }
    editor.commands.focus(undefined, { scrollIntoView: false });
  }

  function attach(file: File) {
    const port = resolvedUploadPort;
    const scope = scopeRef.current;
    if (!editor || !port || !scope) return;
    const intakeId = crypto.randomUUID();
    registerLocalUploadPreview(intakeId, file);
    uploads.begin(intakeId, holder, async (signal, onProgress) => {
      const ready = await port.intake({ file, intakeId, scope, signal, onProgress });
      promoteLocalUploadPreview(intakeId, ready.documentId);
      const position = editor.isDestroyed ? undefined : uploadChips(editor).get(intakeId);
      if (position === undefined) throw new Error(t`The upload was stopped.`);
      editor
        .chain()
        .setNodeSelection(position)
        .insertContent(
          composerReferenceContent({
            kind: "document",
            ...ready,
            authority: authorityForUpload(scope, ready.uri),
            label: uploadLabel(ready.uri, file.name),
            imageCapable: imageCapable(ready.fileType),
            upload: {
              intakeId,
              documentId: ready.documentId,
              uri: ready.uri,
            },
          }),
        )
        .run();
    });
    insertChip({ intakeId, name: file.name, mimeType: file.type || undefined });
  }
  function insertChip(upload: ComposerPendingUploadAttrs) {
    editor?.chain().focus().insertContent({ type: "composerUpload", attrs: { upload } }).run();
  }
  function refuseFolder(name: string) {
    const intakeId = crypto.randomUUID();
    uploads.refuse(intakeId, holder, t`Folders can't be attached`);
    insertChip({ intakeId, name });
  }

  function attachFiles(entries: readonly DroppedEntry[]) {
    if (!editor || !resolvedUploadPort || !scopeRef.current) return;
    onComposerMutateRef.current?.();
    entries.forEach((entry, index) => {
      if (index > 0) editor.commands.insertContent(" ");
      if (entry.kind === "folder") refuseFolder(entry.name);
      else attach(entry.file);
    });
  }
  const attachFilesRef = useRef(attachFiles);
  attachFilesRef.current = attachFiles;

  const showStop = !askOpen && (running || stopStatus !== "idle") && !hasContent;
  const stopInProgress = stopStatus === "pending" || stopStatus === "stopping";
  const keyDown = (event: React.KeyboardEvent) => {
    if (
      event.target instanceof Element &&
      event.target.closest(
        "[data-composer-reference], [data-composer-skill], [data-composer-upload]",
      )
    )
      return;
    if (event.key === "Escape" && showStop && !stopInProgress) {
      event.preventDefault();
      onStop?.();
    }
  };
  const failureCard = submitFailure ? (
    <FailureCard
      tone="error"
      onDismiss={() => {
        setSubmitFailure(false);
        editor?.commands.focus(undefined, { scrollIntoView: false });
      }}
    >
      <p className="min-w-0 flex-1">{t`Couldn't send.`}</p>
    </FailureCard>
  ) : null;
  return (
    <div ref={regionRef} className="contents">
      {cards || failureCard ? (
        <div className="mb-[var(--chat-space-inline)] flex flex-col gap-[var(--chat-space-inline)]">
          {cards}
          {failureCard}
        </div>
      ) : null}
      {takeover ? <div>{takeover}</div> : null}
      <div data-composer-wrap="" className={cn(takeover && "hidden")}>
        {attached}
        {/* biome-ignore lint/a11y/noStaticElementInteractions: Pointer convenience; keyboard focus reaches the editor directly. */}
        <div
          data-composer=""
          data-attachment-scope=""
          data-expanded={expanded ? "" : undefined}
          data-multiline={multiline ? "" : undefined}
          onMouseDown={focusFromFrame}
          className={cn(
            "cursor-text border border-border bg-card [--link-chip-surface:var(--color-card)] px-[var(--chat-card-pad-x)] pt-[var(--chat-card-pad-y)] pb-[var(--chat-card-pad-y)] focus-within:border-focus",
            "rounded-xl",
          )}
          aria-busy={busy || uploadsHeld === "sending" || undefined}
        >
          <ComposerAttachmentTray
            editor={editor}
            projectId={uploadScope?.projectId ?? null}
            onOpen={
              props.onOpenReference && uploadScope
                ? (item) => {
                    void openPlacedDocument(item.documentId, {
                      uri: item.uri,
                      chatId: item.chatThreadId ?? uploadScope.chatId,
                    });
                  }
                : undefined
            }
          />
          <div className="relative">
            <ComposerExpandButton
              editor={editor}
              expanded={expanded}
              multiline={multiline}
              onExpandedChange={setExpanded}
              className="absolute top-0.5 right-0.5 z-10"
            />
            <EditorContent
              editor={editor}
              data-placeholder={
                editorEmpty
                  ? askOpen
                    ? t`Reply in chat instead`
                    : (placeholder ?? rotatingPlaceholder)
                  : undefined
              }
              className="relative before:pointer-events-none before:absolute before:inset-x-[var(--chat-space-inline)] before:top-[var(--chat-space-inline)] before:truncate before:text-base before:leading-relaxed before:text-muted-foreground before:content-[attr(data-placeholder)] md:before:text-[calc(1rem*var(--text-scale))]"
              onKeyDownCapture={keyDown}
            />
          </div>
          {editor ? <AtReferenceMenu editor={editor} /> : null}
          {editor ? <ComposerCommandMenu editor={editor} /> : null}
          <ConnectionLine />
          <div className="mt-[var(--chat-space-inline)] flex items-center gap-[var(--chat-space-inline)]">
            <div className="min-w-0 flex-1">{toolbarLeft}</div>
            {resolvedUploadPort ? (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  hidden
                  multiple
                  onChange={(event) => {
                    attachFiles(
                      Array.from(event.target.files ?? [], (file) => ({ kind: "file", file })),
                    );
                    event.target.value = "";
                  }}
                />
                <IconButton
                  type="button"
                  variant="ghost"
                  size="sm"
                  label={t`Attach file`}
                  onClick={() => fileRef.current?.click()}
                >
                  <Paperclip />
                </IconButton>
              </>
            ) : null}

            {showStop ? (
              <IconButton
                type="button"
                variant="default"
                size="sm"
                data-composer-stop=""
                onClick={() => {
                  editor?.commands.focus("end", { scrollIntoView: false });
                  onStop?.();
                }}
                disabled={stopInProgress}
                label={
                  stopInProgress
                    ? t`Stopping`
                    : stopStatus === "failed"
                      ? t`Couldn't stop`
                      : t`Stop`
                }
                className="relative rounded-full"
              >
                <span className="size-2.5 rounded-sm bg-primary-foreground" />
                {stopInProgress ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-1 rounded-full border-2 border-primary/40 border-t-primary motion-safe:animate-spin"
                  />
                ) : null}
              </IconButton>
            ) : null}
            {!showStop ? (
              <IconButton
                type="button"
                variant="default"
                size="sm"
                onClick={() => void submit()}
                disabled={!hasContent || submitDisabled || uploadsHeld !== null}
                label={t`Send message`}
                aria-describedby={submitDisabledReason ? disabledReasonId : undefined}
                className={running ? "relative rounded-full" : "rounded-lg"}
              >
                <ArrowUp />
                {running ? (
                  <span
                    aria-hidden="true"
                    className="pointer-events-none absolute -inset-1 rounded-full border-2 border-primary/40 border-t-primary motion-safe:animate-spin"
                  />
                ) : null}
              </IconButton>
            ) : null}
            {submitDisabledReason ? (
              <span id={disabledReasonId} className="sr-only">
                {submitDisabledReason}
              </span>
            ) : null}
          </div>
        </div>
      </div>
    </div>
  );
});
