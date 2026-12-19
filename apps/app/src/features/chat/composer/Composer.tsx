import { t } from "@lingui/core/macro";
import type { UploadIntakeResult, UploadIntakeStatus } from "@meridian/contracts/protocol";
import { useQueryClient } from "@tanstack/react-query";
import { TextSelection } from "@tiptap/pm/state";
import { EditorContent, ReactNodeViewRenderer } from "@tiptap/react";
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
  type ComposerSubmitEnvelope,
  composerReferenceContent,
  composerSkillContent,
  isUploadUri,
  pickedReference,
  plainComposerDoc,
  serializeComposerDraft,
  serializeComposerText,
} from "@/client/chat-submissions/composer-document";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { FailureCard } from "@/components/app/FailureCard";
import { notifyFailure } from "@/components/app/failure-toast";
import { Button } from "@/components/ui/button";
import { IconButton } from "@/components/ui/icon-button";
import type { DocumentReference } from "@/core/completion";
import { getEditorChrome } from "@/core/editor/chrome";
import type { ReferenceBrowserCatalog } from "@/core/editor/extensions/at-reference";
import { placeNodes } from "@/core/editor/extensions/reference-drop";
import { dropFiles, fileDropDoor, registerFileDropHost } from "@/core/editor/file-drop";
import { dragPayloadKind } from "@/core/editor/landing/drag-payload";
import type { DropDoor } from "@/core/editor/landing/drop-plan";
import { editorSuggestionHost } from "@/core/editor/suggestion-host";
import { uploads } from "@/core/uploads/upload-store";
import { joinMain } from "@/features/editor/focus-on-open";
import { AtReferenceMenu } from "@/features/editor/surfaces/link/AtReferenceMenu";
import { LinkSurfaces } from "@/features/editor/surfaces/link/LinkSurfaces";
import { skillDragOf } from "@/features/project/context/entry-drag/drag-session";
import { useOpenInEditor } from "@/features/project/context/open-project-document";
import { useOptionalPanePlace } from "@/features/project/pane-place";
import { cn } from "@/lib/utils";
import { ComposerAttachmentTray, registerLocalUploadPreview } from "../attachments";
import { ComposerFoldedAtom, ComposerFoldedNode } from "./ComposerFoldedAtom";
import { ComposerSkillAtom, ComposerSkillNode } from "./ComposerSkillAtom";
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
import { ComposerExpandButton, normalizeComposerDoc, useComposerEditor } from "./useComposerEditor";

export type ComposerUploadScope = { kind: "chat"; projectId: string; chatId: string };

export type ComposerUploadPort = Readonly<{
  reserve?: (input: {
    file: File;
    intakeId: string;
    scope: ComposerUploadScope;
  }) => Promise<string>;
  intake: (input: {
    file: File;
    intakeId: string;
    scope: ComposerUploadScope;
    signal: AbortSignal;
    onProgress?: (percent: number | null) => void;
  }) => Promise<UploadIntakeResult>;
  checkStatus?: (input: {
    projectId: string;
    intakeId: string;
    signal: AbortSignal;
  }) => Promise<UploadIntakeStatus>;
}>;

export type ComposerProps = {
  initialDraft?: ComposerDraftSnapshot | null;
  externalChange?: { seq: number; draft: ComposerDraftSnapshot | null; focus?: boolean };
  onSubmit: (envelope: ComposerSubmitEnvelope) => Promise<boolean>;
  onOpenReference?: (reference: { documentId: string; uri: string }) => void;
  onDraftChange?: (change: ComposerDraftChange) => void;
  onStop?: () => void;
  running?: boolean;
  stopStatus?: "idle" | "pending" | "stopping" | "failed";
  placeholder?: string;
  ariaLabel?: string;
  autoFocus?: boolean;
  toolbarLeft?: ReactNode;
  submitDisabled?: boolean;
  allowEmptySubmit?: boolean;
  submitLabel?: string;
  busy?: boolean;
  submitDisabledReason?: string;
  uploads?: { port: ComposerUploadPort; scope: ComposerUploadScope; holder: string };
  referenceCatalog?: ReferenceBrowserCatalog | null;
  availableSkills?: readonly ComposerAvailableSkill[] | null;
  commands?: readonly ComposerChatCommand[] | null;
  cards?: ReactNode;
  attached?: ReactNode;
  takeover?: ReactNode;
  askOpen?: boolean;
  editing?: boolean;
  onCancelEdit?: () => void;
  onComposerMutate?: () => void;
};
export type ComposerHandle = {
  focus: (position?: "start" | "end") => void;
  insertReference: (reference: DocumentReference, fileKind: "document" | "asset") => void;
  dropAtCaret: (event: globalThis.DragEvent, phase: "drag" | "drop") => boolean;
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
    ariaLabel,
    autoFocus = true,
    toolbarLeft,
    submitDisabled = false,
    allowEmptySubmit = false,
    submitLabel,
    busy = false,
    submitDisabledReason,
    uploads: uploadConfig,
    referenceCatalog = null,
    availableSkills = null,
    commands = null,
    cards,
    attached,
    takeover,
    askOpen = false,
    editing = false,
    onCancelEdit,
    onComposerMutate,
  } = props;
  const onComposerMutateRef = useRef(onComposerMutate);
  onComposerMutateRef.current = onComposerMutate;
  const onCancelEditRef = useRef(onCancelEdit);
  onCancelEditRef.current = onCancelEdit;
  const rotatingPlaceholder = useComposerPlaceholder(running);
  const regionRef = useRef<HTMLDivElement>(null);
  const appliedChange = useRef(props.externalChange?.seq);
  const inFlight = useRef<ComposerSubmitEnvelope | null>(null);
  const mountedRef = useRef(true);
  const uploadPort = uploadConfig?.port;
  const uploadScope = uploadConfig?.scope;
  const holder = uploadConfig?.holder ?? null;
  const scopeRef = useRef<ComposerUploadScope | null>(uploadScope ?? null);
  if (uploadScope) scopeRef.current = uploadScope;
  const availableSkillsRef = useRef(availableSkills);
  availableSkillsRef.current = availableSkills;
  const commandsRef = useRef(commands);
  commandsRef.current = commands;
  const queryClient = useQueryClient();
  const openInEditor = useOpenInEditor(uploadScope?.projectId);
  const openReference = (reference: { documentId: string; uri: string }) => {
    if (isUploadUri(reference.uri) && uploadScope) {
      void openInEditor({
        documentId: reference.documentId,
        uri: reference.uri,
        chatId: uploadScope.chatId,
      });
      return;
    }
    props.onOpenReference?.(reference);
  };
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
      ComposerFoldedNode.extend({
        addNodeView: () =>
          ReactNodeViewRenderer(ComposerFoldedAtom, {
            className:
              "max-w-full align-baseline [&:has([data-expanded])]:block [&:has([data-expanded])]:w-full",
            attrs: { "data-link-chip-slot": "", "data-drag-handle": "" },
            update: ({ oldNode, newNode }) => oldNode.eq(newNode),
            stopEvent: ({ event }) => {
              if (!(event.target instanceof Element)) return false;
              if (event.type === "keydown") {
                return Boolean(event.target.closest("[data-folded-toggle]"));
              }
              return Boolean(
                event.target.closest("[data-folded-toggle], [data-folded-block-body]"),
              );
            },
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

  const skillDoor = useMemo<DropDoor>(
    () => ({
      plan: ({ view }, landing, event) => {
        const dragged = skillDragOf(event);
        const skill = dragged
          ? availableSkillsRef.current?.find((candidate) => candidate.slug === dragged.slug)
          : null;
        if (!skill) return { kind: "refuse" };
        if (landing.kind === "source") {
          return { kind: "refuse", hint: t`This part of the message can’t hold skills` };
        }
        const node = view.state.schema.nodeFromJSON(
          composerSkillContent({
            slug: skill.slug,
            name: skill.name,
            description: skill.description,
          }),
        );
        const placed = placeNodes(view, landing, [node]);
        if (!placed) return { kind: "refuse" };
        return {
          kind: "accept",
          pos: placed.pos,
          hint: t`Add skill`,
          effect: "copy",
          commit: placed.commit,
        };
      },
    }),
    [],
  );

  const {
    editor,
    dropDoors,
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
    uploadProjectId: uploadScope?.projectId ?? null,
    uploadChatId: uploadScope?.chatId ?? null,
    onOpenReference: props.onOpenReference ? openReference : undefined,
    onDraftChange,
    onDocChange: () => setSubmitFailure(false),
    onSubmit: () => void submit(),
    ariaLabel: ariaLabel ?? t`Message`,
    editorClassName:
      "prose-tokens composer-input min-h-10 max-h-60 overflow-y-auto px-[var(--chat-space-inline)] py-[var(--chat-space-inline)] outline-none",
    // Autofocus must be false, not true; undefined keeps Tiptap's restored selection
    autoFocus: autoFocus ? undefined : false,
    extraExtensions: chatExtensions,
    filesDoor: uploadPort ? fileDropDoor : undefined,
    skillDoor,
  });
  const inMain = useOptionalPanePlace() === "main";
  useEffect(() => {
    if (!editing && inMain && editor && !editor.isDestroyed)
      return joinMain(editor.view.dom, { text: true });
  }, [editing, editor, inMain]);
  useEffect(() => {
    if (!editing || !autoFocus || !editor || editor.isDestroyed) return;
    const frame = requestAnimationFrame(() => {
      if (editor.isDestroyed) return;
      const active = document.activeElement;
      if (active?.closest("[data-composer]") && !regionRef.current?.contains(active)) return;
      editor.commands.focus(undefined, { scrollIntoView: false });
    });
    return () => cancelAnimationFrame(frame);
  }, [autoFocus, editing, editor]);
  const referenceCatalogRef = useRef(referenceCatalog);
  referenceCatalogRef.current = referenceCatalog;
  const external = props.externalChange;
  useLayoutEffect(() => {
    if (!editor || !external || external.seq === appliedChange.current) return;
    appliedChange.current = external.seq;
    const { draft, focus } = external;
    queueMicrotask(() => {
      if (editor.isDestroyed) return;
      const { state } = editor;
      const next = normalizeComposerDoc(
        editor.schema.nodeFromJSON(draft?.doc ?? { type: "doc", content: [{ type: "paragraph" }] }),
        editor.schema,
        referenceCatalogRef.current,
      );
      const grew = next.content.size - state.doc.content.size;
      const above = grew > 0 && next.content.cut(grew).eq(state.doc.content);
      const tr = state.tr.setMeta("addToHistory", false);
      if (above) tr.insert(0, next.content.cut(0, grew));
      else tr.replaceWith(0, state.doc.content.size, next.content);
      if (draft && !(above && editor.isFocused))
        tr.setSelection(TextSelection.create(tr.doc, draft.selection.anchor, draft.selection.head));
      runSilent(() => editor.view.dispatch(tr), draft?.revision);
      if (draft && focus) {
        // Wait a frame so a closing popover or opening side panel finishes releasing focus/inert.
        const focusEnd = () => {
          if (editor.isDestroyed) return;
          if (editor.view.dom.closest("[inert]")) {
            requestAnimationFrame(() => {
              if (!editor.isDestroyed) editor.commands.focus("end", { scrollIntoView: false });
            });
            return;
          }
          editor.commands.focus("end", { scrollIntoView: false });
        };
        requestAnimationFrame(focusEnd);
        return;
      }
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
      focus: (position?: "start" | "end") => {
        if (!editor || editor.isDestroyed) return;
        editor.commands.focus(position, { scrollIntoView: false });
      },
      insertReference: (reference) => {
        if (!editor || editor.isDestroyed || !referenceCatalogRef.current) return;
        const revealing = Boolean(onComposerMutateRef.current);
        onComposerMutateRef.current?.();
        editor
          .chain()
          .focus()
          .insertContent(composerReferenceContent(pickedReference(reference)))
          .run();
        if (revealing) {
          requestAnimationFrame(() => {
            if (!editor.isDestroyed) editor.commands.focus();
          });
        }
      },
      dropAtCaret: (event, phase) => {
        if (!editor || editor.isDestroyed || editor.view.dragging) return false;
        const kind = dragPayloadKind(Array.from(event.dataTransfer?.types ?? []));
        const door =
          kind === "entries"
            ? dropDoors.entries
            : kind === "files"
              ? dropDoors.files
              : kind === "skill"
                ? dropDoors.skill
                : undefined;
        if (!door) return false;
        const plan = door.plan(
          editor,
          { kind: "inline", pos: editor.state.selection.from },
          event,
          phase,
        );
        if (!plan) return false;
        if (phase === "drag") return plan.kind === "accept";
        if (plan.kind === "accept") {
          onComposerMutateRef.current?.();
          plan.commit?.(editor.view);
        } else {
          plan.atDrop?.();
        }
        return true;
      },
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
    [dropDoors.entries, dropDoors.files, dropDoors.skill, editor, readHasContent, snapshot],
  );
  const uploadProjectId = uploadScope?.projectId ?? null;
  useEffect(() => {
    const checkStatus = uploadPort?.checkStatus;
    if (!checkStatus || !uploadProjectId || !holder) return;
    return uploads.registerStatusCheck(holder, ({ id, signal }) =>
      checkStatus({ projectId: uploadProjectId, intakeId: id, signal }),
    );
  }, [holder, uploadPort, uploadProjectId]);
  useEffect(() => {
    if (!editor || !uploadPort || !holder) return;
    const initialScope = scopeRef.current;
    if (!initialScope) return;
    const pinnedScopes = new Map<string, ComposerUploadScope>();
    return registerFileDropHost(editor, {
      hostDocumentId: holder,
      watch: false,
      inlineImages: false,
      uriFor: (name) => `.meridian/uploads/${name}`,
      onCommit: () => onComposerMutateRef.current?.(),
      onRefuse: (message) => notifyFailure({ key: "composer-upload", title: message, brief: true }),
      onBegin: (documentId, file) => registerLocalUploadPreview(documentId, file),
      reserve: async ({ documentId, file }) => {
        const scope = scopeRef.current ?? initialScope;
        pinnedScopes.set(documentId, scope);
        try {
          return uploadPort.reserve
            ? await uploadPort.reserve({ file, intakeId: documentId, scope })
            : file.name;
        } catch (error) {
          pinnedScopes.delete(documentId);
          throw error;
        }
      },
      send: async ({ documentId, file, signal, onProgress }) => {
        const scope = pinnedScopes.get(documentId) ?? initialScope;
        const ready = await uploadPort.intake({
          file,
          intakeId: documentId,
          scope,
          signal,
          onProgress,
        });
        pinnedScopes.delete(documentId);
        void queryClient.invalidateQueries({
          queryKey: projectQueryKeys.chatUploads(scope.projectId, scope.chatId),
        });
        return ready;
      },
    });
  }, [editor, holder, queryClient, uploadPort]);
  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  async function submit() {
    if (!editor || submitDisabled || inFlight.current || (!allowEmptySubmit && !readHasContent()))
      return;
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

  // Edit mode is composer state, not a transient chrome layer: registering a
  // retreat keeps it out of replaceOpenTransients() (so @ and / pickers never
  // close it) while still participating in the Escape chain below any open
  // transient layer or suggestion menu.
  useEffect(() => {
    if (!editing || !editor || editor.isDestroyed) return;
    const chrome = getEditorChrome(editor);
    if (!chrome) return;
    return chrome.registerLayerRetreat({
      ownerId: "composer-edit",
      canDismiss: () => {
        const active = document.activeElement;
        return Boolean(active && regionRef.current?.contains(active));
      },
      dismiss: () => onCancelEditRef.current?.(),
    });
  }, [editing, editor]);

  const showStop = !editing && !askOpen && (running || stopStatus !== "idle") && !hasContent;
  const stopInProgress = stopStatus === "pending" || stopStatus === "stopping";
  const keyDownCapture = (event: React.KeyboardEvent) => {
    if (
      event.target instanceof Element &&
      event.target.closest("[data-meridian-link], [data-composer-skill]")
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
      <div className={cn(takeover && "hidden")}>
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
          aria-busy={busy || undefined}
        >
          <ComposerAttachmentTray
            editor={editor}
            projectId={uploadScope?.projectId ?? null}
            onOpen={
              props.onOpenReference && uploadScope
                ? (item) => {
                    void openInEditor({
                      documentId: item.documentId,
                      uri: item.uri,
                      chatId: uploadScope.chatId,
                    });
                  }
                : undefined
            }
          />
          <div className="meridian-editor relative">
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
              onKeyDownCapture={keyDownCapture}
            />
          </div>
          {editor ? <AtReferenceMenu editor={editor} /> : null}
          {editor ? <LinkSurfaces editor={editor} catalog={referenceCatalog} /> : null}
          {editor ? <ComposerCommandMenu editor={editor} /> : null}
          {!editing ? <ConnectionLine /> : null}
          <div className="mt-[var(--chat-space-inline)] flex items-center gap-[var(--chat-space-inline)]">
            <div className="min-w-0 flex-1">{toolbarLeft}</div>
            {uploadPort ? (
              <>
                <input
                  ref={fileRef}
                  type="file"
                  hidden
                  multiple
                  onChange={(event) => {
                    const files = Array.from(event.target.files ?? []);
                    if (editor && !editor.isDestroyed && files.length > 0) {
                      void dropFiles(editor, files, {
                        kind: "inline",
                        pos: editor.state.selection.from,
                      });
                    }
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

            {editing ? (
              <>
                <Button
                  type="button"
                  variant="quiet"
                  size="sm"
                  data-editing-cancel=""
                  onClick={() => onCancelEditRef.current?.()}
                >
                  {t`Cancel`}
                </Button>
                <Button
                  type="button"
                  variant="default"
                  size="sm"
                  data-editing-submit=""
                  onClick={() => void submit()}
                  disabled={(!allowEmptySubmit && !hasContent) || submitDisabled}
                  aria-describedby={submitDisabledReason ? disabledReasonId : undefined}
                >
                  {submitLabel ?? t`Send`}
                </Button>
              </>
            ) : (
              <>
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
                  submitLabel ? (
                    <Button
                      type="button"
                      variant="default"
                      size="sm"
                      onClick={() => void submit()}
                      disabled={(!allowEmptySubmit && !hasContent) || submitDisabled}
                      aria-describedby={submitDisabledReason ? disabledReasonId : undefined}
                    >
                      {submitLabel}
                    </Button>
                  ) : (
                    <IconButton
                      type="button"
                      variant="default"
                      size="sm"
                      onClick={() => void submit()}
                      disabled={(!allowEmptySubmit && !hasContent) || submitDisabled}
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
                  )
                ) : null}
              </>
            )}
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
