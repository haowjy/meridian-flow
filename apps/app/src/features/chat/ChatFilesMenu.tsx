import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { parseToolAddress } from "@meridian/contracts/address";
import { classifyFiletype, type Thread } from "@meridian/contracts/protocol";
import { isHandoffSeed, readHandoffSeed } from "@meridian/contracts/threads";
import { visibleTurns } from "@meridian/thread-client/sync";
import { FileImage, FileText, FileType, Paperclip } from "lucide-react";
import { type ReactNode, useMemo, useRef, useState } from "react";
import { type ChatUpload, useChatUploads } from "@/client/query/useChatUploads";
import { useProjectThreads } from "@/client/query/useProjectThreads";
import { topChatOf } from "@/client/query/useTopChat";
import { useThreadStore } from "@/client/stores";
import { useDensityPopoverCollisionProps } from "@/components/ui/density-popover-collision";
import { dropdownSurfaceVariants } from "@/components/ui/dropdown-presentation";
import { handleListKeys } from "@/components/ui/list-keys";
import { ListRow } from "@/components/ui/list-row";
import { focusPickerOnOpen, PickerResults, PickerSection } from "@/components/ui/picker";
import { Popover, PopoverContent, PopoverTrigger } from "@/components/ui/popover";
import { MenuScratchSection, useChatScratch } from "@/features/project/chat/ChatScratch";
import { schemeLabel } from "@/features/project/context/context-schemes";
import { useReferenceDrag } from "@/features/project/context/entry-drag/reference-source";
import {
  type EntriesRoute,
  TreeDropScope,
  useTreeDropTarget,
} from "@/features/project/context/tree-drop/tree-drop";
import { tabChipClass } from "@/features/project/shell/tab-chip";
import { useClock } from "@/hooks/use-clock";
import { cn } from "@/lib/utils";
import { attachedAgo, uploadTypeLabel } from "./chat-upload-display";
import { insertIntoChatComposer } from "./composer-insertion";
import { useInheritedView } from "./derivation/inherited-view";
import { SourceChatLink, useSourceThread } from "./derivation/SourceChatLink";

const NO_TURNS: never[] = [];

export function ChatFilesMenu({
  projectId,
  threadId,
}: {
  projectId: string;
  threadId: string | null;
}) {
  const { threads } = useProjectThreads(projectId, { enabled: threadId !== null });
  const thread = threadId
    ? (threads?.find((candidate) => candidate.id === threadId) ?? null)
    : null;
  const topChat = topChatOf(thread, threads);
  const chatThread = topChat ? (threads?.find((c) => c.id === topChat.chatId) ?? null) : null;
  if (!threadId || !topChat) return null;
  return (
    <FilesDropdown
      projectId={projectId}
      threadId={threadId}
      chatId={topChat.chatId}
      chatThread={chatThread}
    />
  );
}

function FilesDropdown({
  projectId,
  threadId,
  chatId,
  chatThread,
}: {
  projectId: string;
  threadId: string;
  chatId: string;
  chatThread: Thread | null;
}) {
  const { uploads } = useChatUploads(projectId, chatId);
  const scratch = useChatScratch(projectId, threadId);
  const continuesFrom = useContinuesFrom(chatThread);
  const showScratch = Boolean(scratch.source && (scratch.hasRows || scratch.isError));
  const showUploads = uploads.length > 0;
  const densityPopoverCollisionProps = useDensityPopoverCollisionProps();
  const now = useClock(30_000);
  const [open, setOpen] = useState(false);
  const contentRef = useRef<HTMLDivElement>(null);
  const focusHandoff = useRef(false);

  if (!continuesFrom && !showScratch && !showUploads) {
    // Hidden while open (last file deleted): stay closed so the next file doesn't pop it open.
    if (open) setOpen(false);
    return null;
  }

  const close = (returnFocusToComposer: boolean) => {
    focusHandoff.current = returnFocusToComposer;
    setOpen(false);
  };

  const insert = (upload: ChatUpload) => {
    close(true);
    if (upload.reference) insertIntoChatComposer(threadId, upload.reference, upload.fileKind);
  };

  return (
    <Popover open={open} onOpenChange={(next) => (next ? setOpen(true) : close(false))}>
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={t`Files`}
          aria-expanded={open}
          aria-haspopup="dialog"
          className={cn(
            "focus-ring shrink-0 gap-1.5 whitespace-nowrap px-2.5 text-xs coarse:min-h-11",
            tabChipClass(false),
          )}
        >
          <Paperclip className="size-3.5" aria-hidden />
          <span aria-hidden="true">
            <Trans>Files</Trans>
          </span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        {...densityPopoverCollisionProps}
        ref={contentRef}
        align="end"
        className={cn(
          dropdownSurfaceVariants({ measure: "catalog" }),
          "w-[min(22rem,calc(100vw-1.5rem))]",
        )}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          focusPickerOnOpen(contentRef.current);
        }}
        onCloseAutoFocus={(event) => {
          if (focusHandoff.current) event.preventDefault();
          focusHandoff.current = false;
        }}
        onKeyDown={handleListKeys}
      >
        {continuesFrom ? (
          <p
            className="px-2 py-1.5 text-sm text-muted-foreground"
            onClickCapture={() => close(false)}
          >
            <ContinuesFrom source={continuesFrom} />
          </p>
        ) : null}
        <PickerResults>
          {showScratch ? (
            <MenuScratchSection
              projectId={projectId}
              scratch={scratch}
              onPicked={() => close(false)}
            />
          ) : null}
          {showUploads ? (
            <UploadsRefuseDrops>
              <PickerSection label={schemeLabel("uploads")}>
                {uploads.map((upload) => (
                  <UploadRow
                    key={upload.documentId}
                    upload={upload}
                    now={now}
                    onInsert={() => insert(upload)}
                  />
                ))}
              </PickerSection>
            </UploadsRefuseDrops>
          ) : null}
        </PickerResults>
      </PopoverContent>
    </Popover>
  );
}

function UploadRow({
  upload,
  now,
  onInsert,
}: {
  upload: ChatUpload;
  now: number;
  onInsert: () => void;
}) {
  const Icon = iconFor(upload);
  const name = upload.name;
  const address = parseToolAddress(upload.uri);
  const authority = upload.reference?.authority;
  const drag = useReferenceDrag({
    ref: { kind: "file", id: upload.documentId },
    name,
    kind: classifyFiletype(upload.fileType).kind === "tracked" ? "document" : "asset",
    ...(address?.mount.kind === "uploads" && authority?.kind === "chat" && authority.chatRef
      ? {
          copyFrom: {
            scheme: "uploads" as const,
            path: address.path,
            owner: { chatThreadId: authority.chatId, chatRef: authority.chatRef },
          },
        }
      : {}),
  });
  return (
    <li>
      <ListRow
        density="menu"
        onOpen={onInsert}
        controlProps={{ ...drag, "aria-label": t`Add ${name} to your message` }}
        leading={<Icon aria-hidden className="text-muted-foreground" />}
        title={name}
        detail={uploadTypeLabel(upload.fileType)}
        meta={attachedAgo(upload.attachedAt, now)}
      />
    </li>
  );
}

const refuseUploadsDrops: EntriesRoute = {
  verdict: () => ({
    kind: "refuse",
    label: t`Files can't be dropped into Uploads`,
  }),
  drop: () => {},
};

const UPLOADS_TARGET = { scheme: "uploads", treeRootId: "uploads", folder: null } as const;

function UploadsRefuseDrops({ children }: { children: ReactNode }) {
  const routes = useMemo(() => ({ entries: refuseUploadsDrops }), []);
  return (
    <TreeDropScope routes={routes}>
      <UploadsDropArea>{children}</UploadsDropArea>
    </TreeDropScope>
  );
}

function UploadsDropArea({ children }: { children: ReactNode }) {
  const { dropProps } = useTreeDropTarget(UPLOADS_TARGET);
  return <div {...dropProps}>{children}</div>;
}

function iconFor(upload: ChatUpload) {
  if (upload.fileKind === "document") return FileText;
  if (upload.fileType === "pdf") return FileType;
  if (upload.fileType === "docx" || upload.fileType === "binary") return FileText;
  return FileImage;
}

type ContinuedSource = { threadId: string; title: string | null; trashed: boolean | null };

function ContinuesFrom({ source }: { source: ContinuedSource }) {
  const found = useSourceThread(source.threadId, source.title);
  return (
    <Trans>
      Continues from{" "}
      <SourceChatLink
        threadId={source.threadId}
        title={found.title}
        trashed={found.trashed}
        fallbackName={t`the source chat`}
      />
    </Trans>
  );
}

function useContinuesFrom(chat: Thread | null): ContinuedSource | null {
  const inheritedView = useInheritedView(chat, null);
  const turns = useThreadStore((state) => {
    const cell = chat ? state.syncedByThread[chat.id] : undefined;
    return cell ? visibleTurns(cell) : undefined;
  });
  if (!chat?.originType) return null;
  if (chat.originType === "fork") {
    const view = inheritedView;
    const ownerId = chat.originTurnId
      ? view?.transcript.ownerByTurnId.get(chat.originTurnId)
      : null;
    if (!view || !ownerId) return null;
    const owner = view.owners.get(ownerId);
    return { threadId: ownerId, title: owner?.title ?? null, trashed: owner?.trashed ?? null };
  }
  const seed = (turns ?? NO_TURNS).find(isHandoffSeed);
  const facts = seed ? readHandoffSeed(seed) : null;
  return facts ? { threadId: facts.sourceThreadId, title: facts.sourceTitle, trashed: null } : null;
}
