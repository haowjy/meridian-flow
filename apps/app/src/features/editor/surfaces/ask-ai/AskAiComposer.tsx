import { t } from "@lingui/core/macro";
import { FOLDED_SUMMARY_MAX_LENGTH } from "@meridian/contracts/protocol";
import type { ReferenceNodeInput } from "@meridian/thread-client";
import type { Editor } from "@tiptap/core";
import { PluginKey } from "@tiptap/pm/state";
import type { DecorationSet } from "@tiptap/pm/view";
import { EditorContent } from "@tiptap/react";
import { ArrowUp, Loader2 } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useRef, useState } from "react";
import {
  type ComposerFoldedAttrs,
  composerDocHasContent,
  serializeComposerDraft,
} from "@/client/chat-submissions/composer-document";
import { IconButton } from "@/components/ui/icon-button";
import { getEditorChrome } from "@/core/editor/chrome";
import { ComposerExpandButton, useComposerEditor } from "@/features/chat/composer";
import { documentDisplayName } from "@/features/chat/document-display-name";
import { buildFoldedMessageEnvelope, useSendToOpenChat } from "@/features/chat/send-to-open-chat";
import { useReferenceBrowserCatalog } from "@/features/editor/references/useReferenceBrowserCatalog";
import { AtReferenceMenu } from "@/features/editor/surfaces/link/AtReferenceMenu";
import { LinkSurfaces } from "@/features/editor/surfaces/link/LinkSurfaces";
import { useOpenInEditor } from "@/features/project/context/open-project-document";
import { cn } from "@/lib/utils";
import { EditorPopover } from "../../chrome";
import { useEditorScope } from "../../editor-scope";
import { highlightRange } from "../../range-highlight";

export type AskAiOpenRequest = {
  /** ProseMirror range in the host editor to anchor to and highlight. */
  range: { from: number; to: number };
  /** Optional pre-attached folded chip (summary + full text). Omit when no passage is selected. */
  folded?: ComposerFoldedAttrs | null;
  /** Optional short badge shown in the context strip (defaults to document title). */
  badge?: string;
  /** Optional short excerpt shown beside the badge (defaults to folded summary). */
  quote?: string;
  /** Optional placeholder override (e.g. for AI-check findings). */
  placeholder?: string;
};

type AskAiOpenHandler = (request: AskAiOpenRequest) => void;
const askAiHandlers = new WeakMap<Editor, AskAiOpenHandler>();
const askAiSelectionKey = new PluginKey<DecorationSet>("ask-ai-selection");

export function openAskAiComposer(editor: Editor | null, request: AskAiOpenRequest): boolean {
  if (!editor || editor.isDestroyed) return false;
  const handler = askAiHandlers.get(editor);
  if (!handler) return false;
  handler(request);
  return true;
}

export function clampFoldedSummary(summary: string): string {
  const trimmed = summary.trim();
  return trimmed.length > FOLDED_SUMMARY_MAX_LENGTH
    ? trimmed.slice(0, FOLDED_SUMMARY_MAX_LENGTH)
    : trimmed;
}

export function AskAiComposer({ editor }: { editor: Editor }) {
  const scope = useEditorScope();
  const [state, setState] = useState<{ seq: number; request: AskAiOpenRequest } | null>(null);
  const seqRef = useRef(0);

  useEffect(() => {
    const handler: AskAiOpenHandler = (request) => {
      seqRef.current += 1;
      setState({ seq: seqRef.current, request });
    };
    askAiHandlers.set(editor, handler);
    return () => {
      if (askAiHandlers.get(editor) === handler) askAiHandlers.delete(editor);
    };
  }, [editor]);

  const request = state?.request ?? null;

  useEffect(() => {
    if (!request || editor.isDestroyed) return;
    const docSize = editor.state.doc.content.size;
    const from = Math.min(Math.max(0, request.range.from), docSize);
    const to = Math.min(Math.max(from, request.range.to), docSize);
    if (from >= to) return;
    return highlightRange(editor, askAiSelectionKey, from, to, "meridian-preserved-selection");
  }, [editor, request]);

  const anchorRect = useCallback((): DOMRect | null => {
    if (!request || editor.isDestroyed) return null;
    const docSize = editor.state.doc.content.size;
    const from = Math.min(Math.max(0, request.range.from), docSize);
    const to = Math.min(Math.max(from, request.range.to), docSize);
    try {
      const start = editor.view.coordsAtPos(from);
      const end = to > from ? editor.view.coordsAtPos(to) : start;
      const top = Math.min(start.top, end.top);
      const bottom = Math.max(start.bottom, end.bottom);
      const left = Math.min(start.left, end.left);
      const width = Math.max(1, Math.abs(end.right - start.left));
      return new DOMRect(left, top, width, Math.max(1, bottom - top));
    } catch {
      return null;
    }
  }, [editor, request]);

  const close = useCallback(() => setState(null), []);

  const canRenderBody = Boolean(state && scope.projectId && scope.documentId && scope.holderUri);

  return (
    <EditorPopover
      editor={editor}
      id="ask-ai-composer"
      open={canRenderBody}
      onOpenChange={(open) => {
        if (!open) close();
      }}
      anchorRect={anchorRect}
      align="start"
      side="bottom"
      className="w-[348px] max-w-[calc(100vw-2rem)] rounded-xl border-border-subtle bg-card p-2.5 shadow-float"
    >
      {canRenderBody && state && scope.projectId && scope.documentId && scope.holderUri ? (
        <AskAiComposerBody
          key={state.seq}
          projectId={scope.projectId}
          documentId={scope.documentId}
          holderUri={scope.holderUri}
          workId={scope.workId}
          rootThreadId={scope.rootThreadId ?? null}
          request={state.request}
          onClose={close}
        />
      ) : null}
    </EditorPopover>
  );
}

function AskAiComposerBody({
  projectId,
  documentId,
  holderUri,
  workId,
  rootThreadId,
  request,
  onClose,
}: {
  projectId: string;
  documentId: string;
  holderUri: string;
  workId: string | null;
  rootThreadId: string | null;
  request: AskAiOpenRequest;
  onClose: () => void;
}) {
  const sendToOpenChat = useSendToOpenChat(projectId);
  const openDocument = useOpenInEditor(projectId);
  const referenceCatalog = useReferenceBrowserCatalog({
    projectId,
    workId,
    label: t`Reference a file`,
    rootThreadId,
    documentId,
  });

  const docTitle = documentDisplayName(holderUri);
  const hasFolded = Boolean(request.folded);
  const badge = request.badge ?? docTitle;
  const quote = request.quote ?? request.folded?.summary ?? null;
  const placeholder =
    request.placeholder ?? (hasFolded ? t`Ask AI about this passage…` : t`Ask AI…`);

  const [sending, setSending] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);
  const mountedRef = useRef(true);
  const submitRef = useRef<() => void>(() => undefined);

  useEffect(() => {
    mountedRef.current = true;
    return () => {
      mountedRef.current = false;
    };
  }, []);

  const {
    editor: composerEditor,
    editorEmpty,
    snapshot,
    expanded,
    setExpanded,
    multiline,
    focusFromFrame,
  } = useComposerEditor({
    referenceCatalog,
    onOpenReference: ({ documentId: refDocId, uri }) =>
      void openDocument({ documentId: refDocId, uri }),
    ariaLabel: placeholder,
    editorClassName:
      "prose-tokens composer-input max-h-36 min-w-0 overflow-y-auto py-0.5 outline-none",
    autoFocus: "end",
    onSubmit: () => submitRef.current(),
  });

  useEffect(() => {
    if (!composerEditor) return;
    const clearError = () => setSendError(null);
    composerEditor.on("update", clearError);
    return () => {
      composerEditor.off("update", clearError);
    };
  }, [composerEditor]);

  const handleSubmit = useCallback(async () => {
    if (sending) return;
    const noteDoc = snapshot().doc;
    let payload: { envelope: ReturnType<typeof serializeComposerDraft>; titleHint: string };
    if (!request.folded) {
      if (!composerDocHasContent(noteDoc)) return;
      const envelope = serializeComposerDraft(noteDoc);
      payload = { envelope, titleHint: envelope.text };
    } else {
      const reference: ReferenceNodeInput = {
        kind: "document",
        documentId,
        uri: holderUri,
        label: docTitle,
      };
      const folded: ComposerFoldedAttrs = {
        summary: clampFoldedSummary(request.folded.summary),
        text: request.folded.text,
      };
      const envelope = buildFoldedMessageEnvelope({
        noteDoc,
        reference,
        folded,
      });
      payload = { envelope, titleHint: folded.summary };
    }

    setSendError(null);
    setSending(true);
    const sent = await sendToOpenChat(payload);
    if (!mountedRef.current) return;
    setSending(false);
    if (!sent) {
      setSendError(t`Couldn't send message`);
      return;
    }
    onClose();
  }, [docTitle, documentId, holderUri, onClose, request.folded, sendToOpenChat, sending, snapshot]);

  submitRef.current = () => {
    void handleSubmit();
  };

  const handleKeyDownCapture = (event: KeyboardEvent<HTMLDivElement>) => {
    if (event.key !== "Escape" || event.defaultPrevented) return;
    if ((getEditorChrome(composerEditor)?.layers.length ?? 0) > 0) {
      // Let the inner `@` reference or link popover handle Escape before closing Ask AI.
      event.stopPropagation();
    }
  };

  return (
    // biome-ignore lint/a11y/noStaticElementInteractions: Pointer convenience; keyboard focus reaches the editor directly.
    <div
      data-ask-ai-composer=""
      onKeyDownCapture={handleKeyDownCapture}
      onMouseDown={focusFromFrame}
      className="flex flex-col gap-2"
    >
      {hasFolded ? (
        <div className="flex min-w-0 items-center gap-1.5 rounded-md bg-ink-fill px-2 py-1 text-xs text-muted-foreground">
          <span className="shrink-0 whitespace-nowrap rounded-sm bg-primary/12 px-1.5 py-0.5 text-[11px] font-medium text-jade-text">
            {badge}
          </span>
          <span className="min-w-0 flex-1 truncate">{quote}</span>
        </div>
      ) : null}
      <div
        data-expanded={expanded ? "" : undefined}
        data-multiline={multiline ? "" : undefined}
        className={cn(
          "text-tier-compact flex cursor-text items-end gap-1.5 rounded-md border border-border bg-background py-1 pr-1 pl-2.5 focus-within:border-focus",
        )}
      >
        <div className="meridian-editor relative min-w-0 flex-1">
          <EditorContent
            editor={composerEditor}
            data-placeholder={editorEmpty ? placeholder : undefined}
            className="relative before:pointer-events-none before:absolute before:inset-x-0 before:top-0.5 before:truncate before:text-sm before:leading-relaxed before:text-muted-foreground before:content-[attr(data-placeholder)]"
          />
        </div>
        {composerEditor ? <AtReferenceMenu editor={composerEditor} /> : null}
        {composerEditor ? (
          <LinkSurfaces editor={composerEditor} catalog={referenceCatalog} />
        ) : null}
        <div className="flex flex-col items-center justify-between gap-1 self-stretch">
          <ComposerExpandButton
            editor={composerEditor}
            expanded={expanded}
            multiline={multiline}
            onExpandedChange={setExpanded}
            size="xs"
          />
          <IconButton
            size="xs"
            variant="default"
            label={sending ? t`Sending` : t`Send`}
            disabled={sending || (!hasFolded && editorEmpty)}
            aria-busy={sending || undefined}
            className="mt-auto mb-0.5"
            onMouseDown={(event) => event.preventDefault()}
            onClick={() => void handleSubmit()}
          >
            {sending ? (
              <Loader2 className="size-3.5 motion-safe:animate-spin" aria-hidden />
            ) : (
              <ArrowUp className="size-3.5" aria-hidden />
            )}
          </IconButton>
        </div>
      </div>
      {sendError ? (
        <p role="alert" data-ask-ai-error="" className="px-0.5 text-xs text-destructive">
          {sendError}
        </p>
      ) : null}
    </div>
  );
}
