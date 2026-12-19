import { plural, t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import {
  classifyFiletype,
  type DocumentRemovalRecord,
  type Filetype,
  type ProjectContextTreeScheme,
  type TrashRetention,
} from "@meridian/contracts/protocol";
import { ArchiveRestore } from "lucide-react";
import { type ReactNode, useEffect, useRef } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useCachedChatTitles } from "@/client/query/project-thread-cache";
import { useDocumentTrash, useTrashedDocument } from "@/client/query/useDocumentTrash";
import { useProjectTreeView } from "@/client/query/useProjectTree";
import { useMountedTreeView, useSpaceMounts } from "@/client/query/useSpaceMounts";
import { DocumentNotice } from "@/components/app/DocumentNotice";
import { FileCard } from "@/components/app/FileCard";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";
import type { TreeView } from "@/core/project-tree/tree-view";
import { definitionTargetOf } from "@/features/agents/definition/definition-target";
import { MainSurface } from "@/features/editor/MainSurface";
import { cn } from "@/lib/utils";
import { daysUntilPurge } from "../deletion-retention";
import type { ChatNavigation } from "../routing/chat-navigation";
import { mountLabel, schemeLocation } from "./context-schemes";
import { useDocumentTrashRestore } from "./DocumentTrashRestoreProvider";
import { useOpenInEditor } from "./open-project-document";
import { TrackedDocumentSurface } from "./TrackedDocumentSurface";
import { revealFolderInSidebar } from "./tree-reveal";
import { useDocumentStanding } from "./use-document-standing";
import { useLiveDocumentBinding } from "./use-live-document-binding";

export function TrashedDocument({
  projectId,
  documentId,
  place = "main",
  openChat,
}: {
  projectId: string;
  documentId: string;
  place?: "main" | "side";
  openChat: ChatNavigation["openChat"] | null;
}) {
  const { i18n } = useLingui();
  const accountId = useAccountId();
  const chats = useCachedChatTitles();
  const { personal } = useSpaceMounts(projectId);
  const personalMount = personal?.state === "attached" ? personal.mount : null;
  const listed = useDocumentTrash(projectId).data?.entries.find(
    (entry) => entry.nodeId === documentId,
  );
  const ownerSpaceId = listed?.list.kind === "project" ? listed.list.projectId : projectId;
  const standing = useDocumentStanding(ownerSpaceId, documentId);
  const trashed = standing.kind === "in-trash";
  const file = trashed && standing.node.kind === "file" ? standing.node : null;
  const details = useTrashedDetails(projectId, documentId, standing);
  const personalTree = useMountedTreeView(personalMount, {
    enabled: Boolean(details?.isPersonal) && personalMount !== null,
  });
  const localOriginTree = useProjectTreeView(projectId, details?.scheme ?? "space", {
    workId: null,
    enabled: details !== null && !details.isPersonal,
  });
  const originTree = details?.isPersonal ? personalTree.tree : localOriginTree.tree;
  const folderId = details ? resolveOriginFolderId(originTree, details.folders) : null;
  const bindingKeys = useRef(new WeakMap<object, string>());
  const binding = useLiveDocumentBinding({
    projectId: ownerSpaceId,
    documentId: trashed && !file ? documentId : null,
    owner: "trash-view",
    trashed: true,
  });
  const rawFiletype = trashed ? standing.node.filetype : null;
  const format = classifyFiletype(rawFiletype);
  const { restore } = useDocumentTrashRestore();
  useOpenOnceLiving(projectId, documentId, place === "main" && standing.kind === "in-tree");

  if (
    standing.kind === "purged" ||
    standing.kind === "not-in-list" ||
    standing.kind === "in-draft"
  ) {
    return (
      <MainSurface joined className="p-4">
        <p className={role.emptyLine}>
          {standing.kind === "purged" ? (
            <Trans>Emptied from Trash</Trans>
          ) : (
            <Trans>No longer available</Trans>
          )}
        </p>
      </MainSurface>
    );
  }
  if (standing.kind === "waiting" || binding.state.kind === "opening") {
    return (
      <p role="status" className={cn("px-4 pt-3", role.emptyLine)}>
        <Trans>Loading document…</Trans>
      </p>
    );
  }
  if (binding.state.kind === "failed") {
    return (
      <MainSurface joined className="p-4">
        <InlineErrorRow message={t`Couldn't load this document.`} onRetry={binding.retry} />
      </MainSurface>
    );
  }
  const name = standing.kind === "in-trash" ? standing.node.name : "";
  const session = binding.state.kind === "opened" ? binding.state.session : null;
  let bindingKey: string | undefined;
  if (session) {
    bindingKey = bindingKeys.current.get(session);
    if (!bindingKey) {
      bindingKey = `trash-editor:${crypto.randomUUID()}`;
      bindingKeys.current.set(session, bindingKey);
    }
  }
  const schemaType = format.kind === "tracked" ? format.schemaType : "document";
  const filetype = format.kind === "tracked" ? (rawFiletype as Filetype) : undefined;
  const path = details ? [...details.folders, name].filter(Boolean).join("/") : null;
  const definition =
    details && path && filetype === "markdown" ? definitionTargetOf(details.scheme, path) : null;

  return (
    <MainSurface
      joined={place === "main" && Boolean(file)}
      className="flex h-full min-h-0 flex-col"
    >
      <div className="shrink-0 px-4 pt-3">
        <DocumentNotice
          icon={<ArchiveRestore className="size-4" aria-hidden />}
          action={
            <Button
              size="sm"
              variant="outline"
              onClick={() =>
                standing.kind === "in-trash" &&
                restore([{ ref: { kind: "file", id: documentId }, name, list: listed?.list }])
              }
            >
              <Trans>Restore</Trans>
            </Button>
          }
        >
          {details
            ? trashSentence(details, i18n.locale, accountId, chats, {
                folderId,
                onOpenFolder: revealFolderInSidebar,
                onOpenChat: openChat ? (chatId) => void openChat(chatId) : undefined,
              })
            : null}
        </DocumentNotice>
      </div>
      {file ? (
        <div className="grid min-h-0 flex-1 place-items-center px-6 py-10">
          <FileCard
            name={name}
            mimeType={file.blob?.mime ?? ""}
            sizeBytes={file.blob?.size ?? null}
          />
        </div>
      ) : session ? (
        <div className="relative min-h-0 flex-1">
          <TrackedDocumentSurface
            projectId={projectId}
            definition={definition}
            editorProps={{
              projectId: ownerSpaceId,
              documentId,
              inMain: place === "main",
              session,
              bindingKey,
              active: true,
              editable: false,
              showToolbar: false,
              showCommentsBar: false,
              showWordCount: false,
              schemaType,
              filetype,
              showCollaborationDecorations: false,
            }}
          />
        </div>
      ) : null}
    </MainSurface>
  );
}

function useOpenOnceLiving(projectId: string, documentId: string, living: boolean): void {
  const openDocument = useOpenInEditor(projectId);
  const leaving = useRef(false);
  useEffect(() => {
    if (leaving.current || !living) return;
    leaving.current = true;
    void openDocument({ documentId, to: "main", replace: true });
  }, [living, documentId, openDocument]);
}

type TrashedDetails = {
  scheme: ProjectContextTreeScheme;
  isPersonal: boolean;
  folders: readonly string[];
  actor: DocumentRemovalRecord["actor"];
  kept?: { time: string; retention: TrashRetention };
};
function useTrashedDetails(
  projectId: string,
  documentId: string,
  standing: ReturnType<typeof useDocumentStanding>,
): TrashedDetails | null {
  const trashed = standing.kind === "in-trash" ? standing : null;
  const read = useTrashedDocument(projectId, trashed ? documentId : null).data;
  const listed = useDocumentTrash(projectId).data?.entries.find(
    (entry) => entry.nodeId === trashed?.entry,
  );
  if (!trashed) return null;
  const scheme = trashed.mount ?? listed?.scheme;
  if (!scheme) return null;
  const kept = read ?? listed?.kept;
  return {
    scheme,
    isPersonal: listed?.isPersonal ?? false,
    folders: trashed.folders,
    actor: kept?.actor ?? null,
    ...(kept ? { kept: { time: kept.removal.time, retention: kept.retention } } : {}),
  };
}

function resolveOriginFolderId(tree: TreeView | null, folders: readonly string[]): string | null {
  if (!tree) return null;
  for (let depth = folders.length; depth > 0; depth -= 1) {
    const found = tree.findFolder(folders.slice(0, depth).join("/"));
    if (found) return found.entryId;
  }
  return tree.root.entryId;
}

const INLINE_LINK_CLASS =
  "focus-ring cursor-pointer rounded-sm font-medium text-foreground underline decoration-border underline-offset-2 hover:decoration-foreground";

function trashSentence(
  details: TrashedDetails,
  locale: string,
  accountId: string,
  chats: (chatId: string) => string | null,
  links: {
    folderId: string | null;
    onOpenFolder: (folderId: string) => void;
    onOpenChat?: (chatId: string) => void;
  },
): ReactNode {
  const placeText = details.isPersonal
    ? [mountLabel(PERSONAL_SPACE_ALIAS), ...details.folders].filter(Boolean).join(" / ")
    : schemeLocation(details.scheme, details.folders);
  const place: ReactNode = links.folderId ? (
    <button
      type="button"
      className={INLINE_LINK_CLASS}
      onClick={() => links.folderId && links.onOpenFolder(links.folderId)}
    >
      {placeText}
    </button>
  ) : (
    placeText
  );
  if (!details.kept)
    return deletedSentence(details.actor, place, null, accountId, chats, links.onOpenChat);
  const time = new Date(details.kept.time);
  const deleted = new Intl.DateTimeFormat(
    locale,
    time.getFullYear() === new Date().getFullYear()
      ? { month: "short", day: "numeric" }
      : { dateStyle: "medium" },
  ).format(time);
  return (
    <>
      {deletedSentence(details.actor, place, deleted, accountId, chats, links.onOpenChat)}{" "}
      {retentionSentence(details.kept.retention, locale)}
    </>
  );
}

function deletedSentence(
  actor: DocumentRemovalRecord["actor"],
  place: ReactNode,
  deleted: string | null,
  accountId: string,
  chats: (chatId: string) => string | null,
  onOpenChat?: (chatId: string) => void,
): ReactNode {
  if (actor?.kind === "user" && actor.userId === accountId)
    return deleted ? (
      <Trans>
        Deleted from {place} by you on {deleted}.
      </Trans>
    ) : (
      <Trans>Deleted from {place} by you.</Trans>
    );
  if (actor?.kind === "user" && actor.displayName) {
    const name = actor.displayName;
    return deleted ? (
      <Trans>
        Deleted from {place} by {name} on {deleted}.
      </Trans>
    ) : (
      <Trans>
        Deleted from {place} by {name}.
      </Trans>
    );
  }
  if (actor?.kind === "agent") {
    const chatTitle = actor.chatTitle ?? (actor.chatId ? chats(actor.chatId) : null);
    if (chatTitle) {
      const chat: ReactNode =
        actor.chatId && onOpenChat ? (
          <button
            type="button"
            className={INLINE_LINK_CLASS}
            onClick={() => actor.chatId && onOpenChat(actor.chatId)}
          >
            {chatTitle}
          </button>
        ) : (
          chatTitle
        );
      return deleted ? (
        <Trans>
          Deleted from {place} by the AI in {chat} on {deleted}.
        </Trans>
      ) : (
        <Trans>
          Deleted from {place} by the AI in {chat}.
        </Trans>
      );
    }
    return deleted ? (
      <Trans>
        Deleted from {place} by the AI in a chat on {deleted}.
      </Trans>
    ) : (
      <Trans>Deleted from {place} by the AI in a chat.</Trans>
    );
  }
  return deleted ? (
    <Trans>
      Deleted from {place} on {deleted}.
    </Trans>
  ) : (
    <Trans>Deleted from {place}.</Trans>
  );
}

function retentionSentence(retention: TrashRetention, locale: string): string {
  if (retention.kind === "held") {
    if (retention.works.length === 0) {
      return t`Kept while a draft has changes to it.`;
    }
    const works = new Intl.ListFormat(locale, { type: "conjunction" }).format(
      retention.works.map(({ name }) => name),
    );
    return retention.works.length === 1
      ? t`Kept while ${works} has changes to it.`
      : t`Kept while ${works} have changes to it.`;
  }
  const days = daysUntilPurge(retention.purgeAt, Date.now());
  return plural(days, {
    one: "Deleted forever in # day.",
    other: "Deleted forever in # days.",
  });
}
