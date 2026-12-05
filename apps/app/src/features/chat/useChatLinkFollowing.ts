/**
 * Chat's half of link following: the scope, destination, and outcome host a
 * transcript's links follow through, over the shared `features/links` follower.
 * `ChatView` provides the returned navigation to transcript references and
 * renders the returned dialog props.
 *
 * Scope: the thread's Work, and its lineage while the thread is on No Work (a
 * bare `.meridian/scratch/` is the lineage's), with no base URI (so relative links are
 * text). It is pending only while the thread or the Works snapshot is loading; a click
 * then waits, showing checking, and is never answered from a guessed Work.
 * A null thread binding remains pending rather than guessing No Work. A No
 * Work thread uses the locked row id whichever snapshot names it first, so
 * the scope does not
 * change identity mid-load and drop a click. A thread whose Work the loaded
 * snapshot does not have (deleted, or not visible) asks with its own binding,
 * and the server answers. Known gap: the server answers null once that Work is
 * gone, so existing names read as missing; the thread normally disappears with
 * its Work, and the fix is the server's.
 *
 * Destination: the Editor, opened the way chat's other document doors open it
 * (exact-reference pills, tool-row names), with no explicit host Work: the
 * route keeps the current Editor Work. Having the Editor
 * adopt the chat's Work is a decision for all of chat's doors at once.
 *
 * Visibility: `active` is the chat's visibility, so hiding the side or opening
 * Settings aborts a follow and dismisses its dialog. ChatView remounts per
 * thread, so switching threads aborts too.
 *
 * Drawing: the chat owns one resolution cache and hands it to the follower and
 * to the transcript, so a syntax link's chip and a click on it read the same
 * answer. One requester asks about every link the transcript shows, batched.
 * The cache is created once and never destroyed, as the follower's own would
 * be: `destroy()` drops listeners, and a StrictMode remount keeps the
 * instance.
 *
 * Doors: a URI door (a written-document name, a passage row) follows through this same
 * follower, carrying its shell's placement policy. One chat, one latest click: a door
 * and a transcript link cancel each other, and a hidden chat or a switched thread
 * cancels both.
 *
 * Exact `@` references in writer messages read the replay by identity
 * (`useReferenceAvailability`), so a deleted document turns its references
 * dashed at once.
 */

import { visibleMountedPath } from "@meridian/contracts/address";
import type { Thread, Work } from "@meridian/contracts/protocol";
import { type ComponentProps, useCallback, useMemo, useState } from "react";
import { contextRouteRequest } from "@/client/project-shell/project-route";

import { useTopChat } from "@/client/query/useTopChat";
import { useWorks } from "@/client/query/useWorks";
import { createLinkAnswerCache, createLinkRequester } from "@/core/editor/links";
import {
  type LinkDestination,
  type LinkDocumentRef,
  type LinkFollowDialog,
  type LinkResolutionScope,
  useFollowOutcomeState,
  useLinkableDocuments,
  useLinkFollower,
} from "@/features/links";
import { useOpenProjectDocument } from "@/features/project/context/open-project-document";
import { useLinkPlacement } from "@/features/project/review-launch";
import { useOpenContextRoute } from "@/features/project/routing/ProjectNavigationContext";
import { useOptionalOpenProjectFolder } from "@/features/project/side/SideView";
import type { TranscriptLinkNavigation } from "@/rich-content/TranscriptReference";
import { type ChatDoors, type ContextPassageAnchor, useChatDoors } from "./ChatContextNavigation";

function chatLinkScope({
  projectId,
  activeWork,
  thread,
  draftId,
  rootThreadId,
  chatThreadId,
  noWorkId,
  worksSettled,
}: {
  projectId: string;
  activeWork: Pick<Work, "id"> | null;
  thread: Pick<Thread, "workId"> | null;
  draftId: string | null;
  rootThreadId: string | null;
  chatThreadId: string | null;
  noWorkId: string | null;
  worksSettled: boolean;
}): LinkResolutionScope | "pending" {
  if (activeWork)
    return { projectId, workId: activeWork.id, draftId, rootThreadId, chatThreadId, baseUri: null };
  if (!worksSettled || !thread?.workId) return "pending";
  return {
    projectId,
    workId: thread.workId,
    draftId,
    rootThreadId: thread.workId === noWorkId ? rootThreadId : null,
    chatThreadId,
    baseUri: null,
  };
}

export function useChatLinkFollowing({
  projectId,
  activeThread,
  activeWork,
  active,
}: {
  projectId: string;
  activeThread: Thread | null;
  activeWork: Work | null;
  active: boolean;
}): {
  navigation: TranscriptLinkNavigation;
  openDocument: LinkDestination;
  dialog: ComponentProps<typeof LinkFollowDialog>;
  doors: {
    open: (uri: string, passage?: ContextPassageAnchor) => void;
    canOpen: ChatDoors["canOpen"];
  } | null;
} {
  const { status: worksStatus, noWork } = useWorks(projectId);
  const threadKnown = activeThread !== null;
  const threadWorkId = activeThread?.workId ?? null;
  const draftId = activeThread?.draftId ?? null;
  const noWorkId = noWork?.id ?? null;
  const lineageId = activeThread?.rootThreadId ?? null;
  const chatThreadId =
    useTopChat(projectId, activeThread)?.chatId ??
    (activeThread?.kind === "subagent" ? null : (activeThread?.id ?? null));
  const scope = useMemo(
    () =>
      chatLinkScope({
        projectId,
        activeWork,
        thread: threadKnown ? { workId: threadWorkId } : null,
        draftId,
        rootThreadId: activeWork?.isNoWork || threadWorkId === noWorkId ? lineageId : null,
        chatThreadId,
        noWorkId,
        worksSettled: worksStatus !== "loading" && worksStatus !== "disabled",
      }),
    [
      activeWork,
      draftId,
      projectId,
      threadKnown,
      threadWorkId,
      noWorkId,
      lineageId,
      chatThreadId,
      worksStatus,
    ],
  );
  const index = useLinkableDocuments(
    scope === "pending" ? { projectId: null, workId: null } : scope,
  );

  const openReferenceDocument = useOpenProjectDocument(projectId);
  const openRoute = useOpenContextRoute();
  const openLive = useCallback(
    async (document: LinkDocumentRef, placeBeside?: () => boolean) => {
      if (document.crossSpace && "alias" in document.crossSpace && openRoute) {
        const path = document.crossSpace.path.replace(/^\/+/, "");
        if (!visibleMountedPath(path)) return { kind: "refused" as const, reason: "gone" as const };
        const result = await openRoute(
          contextRouteRequest({
            scheme: "space",
            mountAlias: document.crossSpace.alias,
            path,
            documentId: document.documentId,
          }),
        );
        if (result.kind === "applied")
          return { kind: "committed" as const, documentId: document.documentId };
        if (result.kind === "failed")
          return { kind: "refused" as const, reason: "lookup-failed" as const };
        return { kind: "cancelled" as const };
      }
      return openReferenceDocument({
        documentId: document.documentId,
        placeBeside,
        ...(document.trashed ? { trashed: true as const } : {}),
        ...(document.focus ? { focus: true as const } : {}),
      });
    },
    [openReferenceDocument, openRoute],
  );
  const place = useLinkPlacement(projectId, draftId);
  const linkWorkId = activeWork?.id ?? null;
  const open = useCallback<LinkDestination>(
    (document) => place(document, openLive, linkWorkId),
    [place, openLive, linkWorkId],
  );
  const openFolder = useOptionalOpenProjectFolder();
  const { outcome, reporter } = useFollowOutcomeState();
  const [resolution] = useState(createLinkAnswerCache);
  const [requester] = useState(() => createLinkRequester(resolution));
  const follower = useLinkFollower({
    scope,
    index,
    resolution,
    active,
    open,
    openFolder,
    reporter,
  });

  const shellDoors = useChatDoors();
  const doors = useMemo(
    () =>
      shellDoors
        ? {
            canOpen: shellDoors.canOpen,
            open: (uri: string, passage?: ContextPassageAnchor) => {
              const door = shellDoors.prepare(uri, passage);
              if (door) follower.follow(door.link, null, door.policy);
            },
          }
        : null,
    [follower, shellDoors],
  );

  const navigation = useMemo<TranscriptLinkNavigation>(
    () => ({
      follow: (target) => {
        shellDoors?.retire();
        follower.follow(target);
      },
      openFolder,
      canFollow: follower.canFollow,
      resolution,
      watch: requester.watch,
    }),
    [follower, openFolder, requester, resolution, shellDoors],
  );

  return {
    navigation,
    openDocument: open,
    doors,
    dialog: {
      outcome,
      projectId,
      scratchRootThreadId: scope === "pending" ? null : (scope.rootThreadId ?? null),
      onClose: follower.dismiss,
      onRetry: follower.retry,
      onOpen: (document) => open(document),
    },
  };
}
