/**
 * Chat's half of link following: the scope, destination, and outcome host a
 * transcript's links follow through, over the shared `features/links` follower.
 * `ChatView` provides the returned navigation to transcript references and
 * renders the returned dialog props.
 *
 * Scope: the thread's Work, and its lineage while the thread is on No Work (a
 * bare `.meridian/scratch/` is the lineage's), with Space-root base URI `"/"`
 * (so relative links resolve from the Space root). It is pending only while the thread or the Works snapshot is loading; a click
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
 * Exact `@` references in writer messages share this same resolution cache and
 * requester by `doc:`/`folder:` ref, so a deleted document turns its references
 * dashed at once.
 */

import type { Thread, Work } from "@meridian/contracts/protocol";
import { type ComponentProps, useCallback, useMemo, useState } from "react";

import { useTopChat } from "@/client/query/useTopChat";
import { useWorks } from "@/client/query/useWorks";
import { createLinkAnswerCache, createLinkRequester } from "@/core/editor/links";
import {
  type LinkDestination,
  type LinkFollowDialog,
  type LinkResolutionScope,
  useFollowOutcomeState,
  useLinkableDocuments,
  useLinkFollower,
} from "@/features/links";
import { useReferenceDragStart } from "@/features/project/context/entry-drag/reference-source";
import {
  openRequestFromLink,
  useOpenInEditor,
} from "@/features/project/context/open-project-document";
import { useOptionalOpenProjectFolder } from "@/features/project/side/document-slot";
import type { TranscriptLinkNavigation } from "@/rich-content/TranscriptReference";
import { type ChatDoors, type ContextPassageAnchor, useChatDoors } from "./ChatContextNavigation";
import { useChatWriteTarget } from "./useChatWriteTarget";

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
    return { projectId, workId: activeWork.id, draftId, rootThreadId, chatThreadId, baseUri: "/" };
  if (!worksSettled || !thread?.workId) return "pending";
  return {
    projectId,
    workId: thread.workId,
    draftId,
    rootThreadId: thread.workId === noWorkId ? rootThreadId : null,
    chatThreadId,
    baseUri: "/",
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
  const writeTarget = useChatWriteTarget(activeThread);
  const threadKnown = activeThread !== null;
  const threadWorkId = writeTarget.workId;
  const draftId = writeTarget.draftId;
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

  const openInEditor = useOpenInEditor(projectId);
  const linkWorkId = activeWork?.id ?? null;
  const open = useCallback<LinkDestination>(
    (document) => openInEditor(openRequestFromLink(document, { workId: linkWorkId, draftId })),
    [openInEditor, linkWorkId, draftId],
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
            open: (uri: string, passage?: ContextPassageAnchor, turnDraftId?: string | null) => {
              const door = shellDoors.prepare(uri, passage, turnDraftId);
              if (door) follower.follow(door.link, null, door.policy);
            },
          }
        : null,
    [follower, shellDoors],
  );

  const startDrag = useReferenceDragStart();

  const navigation = useMemo<TranscriptLinkNavigation>(
    () => ({
      follow: (target, options) => {
        shellDoors?.retire();
        const policy =
          options?.draftId !== undefined
            ? {
                ...(options.background ? { background: true as const } : {}),
                open: (document: Parameters<LinkDestination>[0]) =>
                  openInEditor(
                    openRequestFromLink(document, {
                      workId: linkWorkId,
                      draftId: options.draftId ?? null,
                    }),
                  ),
              }
            : options?.background
              ? { background: true as const }
              : undefined;
        follower.follow(target, null, policy);
      },
      openFolder,
      canFollow: follower.canFollow,
      resolution,
      watch: requester.watch,
      startDrag: startDrag ?? undefined,
    }),
    [follower, linkWorkId, openFolder, openInEditor, requester, resolution, shellDoors, startDrag],
  );

  return {
    navigation,
    openDocument: open,
    doors,
    dialog: {
      outcome,
      projectId,
      scratchWorkId: scope === "pending" ? null : (scope.workId ?? null),
      scratchRootThreadId: scope === "pending" ? null : (scope.rootThreadId ?? null),
      onClose: follower.dismiss,
      onRetry: follower.retry,
      onOpen: (document) => open(document),
    },
  };
}
