import {
  type DocumentId,
  type DraftId,
  draftItemKey,
  parseDraftItemKey,
} from "@meridian/contracts";
import { PERSONAL_SPACE_ALIAS } from "@meridian/contracts/address";
import type { ProjectDto as Project } from "@meridian/contracts/projects";
import {
  type ContextOwner,
  contextOwner,
  type DocumentAddressResult,
  type ProjectMountsResponse,
} from "@meridian/contracts/protocol";
import { hashKey, useQueryClient } from "@tanstack/react-query";
import { useBlocker, useRouter, useRouterState } from "@tanstack/react-router";
import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  useSyncExternalStore,
} from "react";
import {
  useContextRemovalCoordinator,
  useOptionalPresentedDocuments,
  useProjectStandings,
} from "@/client/account/account-context";
import type { DraftPin } from "@/client/project-shell/document-views";
import {
  type ContextRouteRequest,
  contextRouteRequest,
  type NavigationOptions,
  type NavigationSettlement,
  type PreparedWorkspaceNavigation,
  type ProjectRouteCommands,
} from "@/client/project-shell/project-route";
import { projectQueryKeys } from "@/client/query/project-query-keys";
import { useDraftStanding } from "@/client/query/useDraftStanding";
import { useDraftOnly, useOwnerDrafts } from "@/client/query/useOwnerDrafts";
import { type TreeViewResult, useProjectTreeViews } from "@/client/query/useProjectTree";
import { ownerOfSource, useProjectTrees } from "@/client/query/useProjectTrees";
import { useMountedTreeView, useSpaceMounts } from "@/client/query/useSpaceMounts";
import { isEditorScheme } from "@/client/stores";
import { treeRouteLocation } from "@/lib/tree-address";
import { originalBrowserSearch } from "@/router-search";
import { ProjectDocumentNavigationProvider } from "../context/open-project-document";
import { removalAnswer } from "../context/removal-answer";
import { useDocumentStanding } from "../context/use-document-standing";
import { ProjectView } from "../ProjectView";
import { useDraftTreeVersion } from "../tree-version";
import { useScopeDraftOwner, useWorkScopeState } from "../use-work-scope";
import { ChatNavigationProvider, useProjectChatNavigation } from "./chat-navigation";
import { addressDraftOwner } from "./document-address-draft";
import { createEditorDocumentCommand, prepareEditorDestination } from "./editor-document-command";
import {
  draftOnlyAt,
  draftOnlyTarget,
  type ReplayAddress,
  resolveReplayAddress,
} from "./local-document-address";
import { type MainReviewControls, reviewOpenedFrom } from "./main-review";
import {
  type AddressAdmission,
  addressedDocument,
  canonicalAddressIssue,
  ProjectAddressDocument,
} from "./ProjectAddressDocument";
import { ProjectNavigationProvider, type TrashNavigation } from "./ProjectNavigationContext";
import type { ProjectRouteIssue } from "./ProjectRouteBoundary";
import {
  addressLineage,
  addressScratchWorkId,
  type ProjectAddress,
  type ProjectDestination,
  parseProjectAddress,
  withoutDraft,
  withoutReview,
} from "./project-address";
import { createProjectNavigation } from "./project-navigation";
import { rememberedRouteDocument, routeDocumentMark, routePlaceKey } from "./route-document";

type ReadableProjectRouteProps = {
  project: Project;
  user: { userId: string };
};
const NO_TREE: TreeViewResult = { tree: null, isComplete: false, isError: false };

export function ReadableProjectRoute({ project, user }: ReadableProjectRouteProps) {
  const projectId = project.id;
  const router = useRouter();
  const location = useRouterState({ select: (state) => state.location });
  const parsed = parseProjectAddress(location.pathname, originalBrowserSearch(location.search));
  const address: ProjectAddress =
    parsed.kind === "valid"
      ? parsed.address
      : {
          projectId: project.id,
          destination: { kind: "chat-home" },
        };
  const destination = address.destination;
  const [navigation, setNavigation] = useState<ReturnType<typeof createProjectNavigation> | null>(
    null,
  );
  const chat = useProjectChatNavigation({
    accountId: user.userId,
    projectId,
    mainChat:
      destination.kind === "chat"
        ? { kind: "thread", threadId: destination.chatId }
        : destination.kind === "chat-home"
          ? { kind: "home" }
          : null,
    go: (next, options) => go(toDestination(next), options),
  });
  const editorScope = useWorkScopeState(projectId);
  const workId = editorScope.workId;
  const scopeDraft = useScopeDraftOwner(projectId).draftId || null;
  const presented = useOptionalPresentedDocuments();
  useBlocker({
    shouldBlockFn: async () => (navigation ? !(await navigation.allowDeparture()) : false),
    enableBeforeUnload: () => navigation?.hasUnsavedChanges() ?? false,
  });
  useLayoutEffect(() => {
    const coordinator = createProjectNavigation({
      read: () => ({
        href: router.history.location.href,
        key: router.history.location.state.__TSR_key ?? "",
        state: { ...router.history.location.state },
      }),
      subscribe: (listener) => router.history.subscribe(listener),
      flush: () => router.history.flush(),
      settlePendingTraversal: () => router.history.settlePendingTraversal(),
      replaceEntry: (href, state) => {
        void router.navigate({
          href,
          state,
          replace: true,
          resetScroll: false,
          ignoreBlocker: true,
        });
      },
      navigate: (href, options) =>
        router.navigate({
          href,
          replace: options.replace,
          state: options.state,
          ignoreBlocker: true,
        }),
    });
    setNavigation(coordinator);
    return () => coordinator.dispose();
  }, [router]);
  useEffect(() => {
    if (!navigation || parsed.kind !== "valid") return;
    const ticket = navigation.captureForEntry(location.state.__TSR_key ?? "");
    if (!ticket) return;
    navigation.repairAddress(ticket);
  }, [navigation, location]);

  const trees = useProjectTrees(projectId);
  const documentTree = useMemo(
    () => ({ findDocument: (id: string) => trees.find(id)?.file ?? null }),
    [trees],
  );
  const latest = useRef({
    address,
    location,
    navigation,
    editorWorkId: workId,
    documentTree,
    draftOnlyId: null as string | null,
  });
  const addressDocumentIdRef = useRef<string | undefined>(undefined);
  const captureNavigation = useCallback(() => {
    const current = latest.current.navigation;
    const ticket = current?.beginIntent();
    return () => !!ticket && !!current?.isCurrent(ticket);
  }, []);

  const resourceDestination =
    destination.kind === "document" && !isEditorScheme(destination.scheme);
  const documentDestination =
    destination.kind === "document" && !resourceDestination ? destination : null;
  const lineage = addressLineage(address);
  const scratchWork = addressScratchWorkId(address);
  const locatorOwner: { workId?: string; rootThreadId?: string } =
    documentDestination?.scheme === "scratch"
      ? lineage
        ? { rootThreadId: lineage }
        : scratchWork
          ? { workId: scratchWork }
          : {}
      : {};
  const addressOwner: ContextOwner =
    documentDestination?.scheme !== "scratch"
      ? { workId: null }
      : contextOwner(scratchWork ?? null, lineage);
  const mountAlias = documentDestination?.mountAlias ?? null;
  const standings = useProjectStandings();
  const queryClient = useQueryClient();
  const spaceMounts = useSpaceMounts(projectId);
  useLayoutEffect(() => {
    const release = standings.beginMountSync(projectId);
    const key = projectQueryKeys.mounts(projectId);
    const keyHash = hashKey(key);
    const sync = () => {
      const state = queryClient.getQueryState<ProjectMountsResponse>(key);
      if (state?.status !== "success" || !state.data) {
        standings.setMounts(projectId, null);
        return;
      }
      const ids = state.data.mounts.map((mount) => mount.targetSpaceId);
      if (state.data.personal.state === "attached") {
        ids.unshift(state.data.personal.mount.targetSpaceId);
      }
      standings.setMounts(projectId, ids);
    };
    sync();
    const unsubscribe = queryClient.getQueryCache().subscribe((event) => {
      if (
        event.query.queryHash === keyHash &&
        (event.type === "updated" || event.type === "added" || event.type === "removed")
      ) {
        sync();
      }
    });
    return () => {
      unsubscribe();
      release();
    };
  }, [projectId, queryClient, standings]);
  const selfPersonalMount =
    mountAlias === PERSONAL_SPACE_ALIAS &&
    spaceMounts.isResolved &&
    spaceMounts.personal?.state === "self";
  useLayoutEffect(() => {
    if (!selfPersonalMount || !documentDestination || !navigation) return;
    const ticket = navigation.captureForEntry(location.state.__TSR_key ?? "");
    if (ticket) {
      void navigation.replaceIfCurrent(ticket, {
        ...address,
        destination: {
          kind: "document",
          scheme: "space",
          path: documentDestination.path,
        },
      });
    }
  }, [selfPersonalMount, documentDestination, navigation, location, address]);
  const activeMount = useMemo(
    () => spaceMounts.resolveMount(mountAlias),
    [mountAlias, spaceMounts.resolveMount],
  );
  const mountedTree = useMountedTreeView(activeMount, { enabled: activeMount !== null });
  const addressSchemes = useMemo(
    () => (documentDestination && !mountAlias ? [documentDestination.scheme] : []),
    [documentDestination?.scheme, mountAlias],
  );
  const addressTrees = useProjectTreeViews(projectId, addressSchemes, {
    workId: addressOwner.workId,
    rootThreadId: addressOwner.rootThreadId,
    enabled: !!documentDestination && !mountAlias,
  });
  const addressTree: TreeViewResult = !documentDestination
    ? NO_TREE
    : mountAlias
      ? activeMount
        ? mountedTree
        : {
            tree: null,
            isComplete: !spaceMounts.isLoading && !selfPersonalMount,
            isError: spaceMounts.isError,
          }
      : addressTrees[documentDestination.scheme];
  const [admission, setAdmission] = useState<AddressAdmission | null>(null);
  const namedDocumentId = address.itemKey ? parseDraftItemKey(address.itemKey)?.documentId : null;
  const routePlace = routePlaceKey(documentDestination, locatorOwner);
  const markedId = rememberedRouteDocument(location.state, routePlace);
  const standing = useDocumentStanding(
    projectId,
    address.itemKey ? (namedDocumentId ?? null) : markedId,
    mountAlias,
  );
  const withdrawnTo = standing.kind === "in-draft" ? standing.draftId : null;
  const followDraft =
    !address.itemKey && markedId && withdrawnTo
      ? draftItemKey(withdrawnTo as DraftId, markedId as DocumentId)
      : undefined;
  const itemKey = address.itemKey ?? followDraft;
  const draftOwner = addressDraftOwner({ itemKey });
  const addressKind = !itemKey ? "plain" : draftOwner ? "draft" : "pending";
  const closingDocumentId = followDraft ? markedId : (namedDocumentId ?? null);
  const rememberedId = itemKey ? null : markedId;
  const movedTo = rememberedId ? trees.find(rememberedId) : null;
  const abandoned =
    !!rememberedId &&
    !movedTo &&
    trees.isComplete &&
    standing.kind !== "in-trash" &&
    standing.kind !== "purged" &&
    standing.kind !== "deleted";
  const boundDocumentId = itemKey ? (closingDocumentId ?? null) : abandoned ? null : rememberedId;
  const replayAddress = useMemo(
    () =>
      documentDestination && addressKind === "plain"
        ? resolveReplayAddress({
            projectId: activeMount?.targetSpaceId ?? projectId,
            accountId: user.userId,
            destination: documentDestination,
            workId: addressOwner.workId ?? null,
            rootThreadId: addressOwner.rootThreadId ?? null,
            tree: addressTree,
            boundDocumentId,
          })
        : undefined,
    [
      activeMount?.targetSpaceId,
      addressTree,
      addressKind,
      documentDestination,
      addressOwner.workId,
      addressOwner.rootThreadId,
      projectId,
      user.userId,
      boundDocumentId,
    ],
  );
  const listedOwner = documentDestination ? (draftOwner ?? scopeDraft) : null;
  const listedDrafts = useOwnerDrafts(projectId, listedOwner);
  const isDraftOnly = useDraftOnly(projectId, listedOwner);
  const listRead = listedDrafts.status === "ready" || listedDrafts.status === "empty";
  const draftItem =
    itemKey && listRead
      ? (listedDrafts.files?.find((file) => file.item.itemKey === itemKey)?.item ?? null)
      : undefined;
  const withdrawnHere = !!draftOwner && withdrawnTo === draftOwner;
  const draftVersion = useDraftTreeVersion(
    withdrawnHere ? draftOwner : (draftItem?.draftId ?? null),
  );
  const draftDeletes = !withdrawnHere && draftItem?.tree?.deleted === true;
  const draftTrees = useProjectTrees(
    !mountAlias && draftVersion && !draftDeletes ? projectId : "",
    {
      version: draftVersion ?? undefined,
    },
  );
  const endUndecided = !withdrawnHere && draftItem === null;
  const mountedDraftTree = useMountedTreeView(activeMount, {
    enabled:
      activeMount !== null &&
      addressKind === "draft" &&
      !endUndecided &&
      !draftDeletes &&
      draftVersion !== null,
    version: draftVersion ?? undefined,
  });
  const mountedReviewTree: TreeViewResult = activeMount
    ? endUndecided || draftDeletes
      ? mountedTree
      : mountedDraftTree
    : {
        tree: null,
        isComplete: !spaceMounts.isLoading && !selfPersonalMount,
        isError: spaceMounts.isError,
      };
  const reviewTree = endUndecided || draftDeletes ? trees : draftTrees;
  const draftAddress = useMemo((): ReplayAddress | undefined => {
    if (addressKind !== "draft") return undefined;
    if (!closingDocumentId) return { kind: "absent" };
    if (mountAlias) {
      if (spaceMounts.isLoading || selfPersonalMount) return undefined;
      if (!activeMount) return { kind: "absent" };
    }
    const isComplete = mountAlias ? mountedReviewTree.isComplete : reviewTree.isComplete;
    let resolved: {
      projectId: string;
      destination: Extract<ProjectDestination, { kind: "document" }>;
      workId: string | null;
      rootThreadId: string | null;
      tree: TreeViewResult;
    } | null = null;
    if (withdrawnHere || draftItem !== undefined) {
      if (mountAlias && activeMount) {
        const file = mountedReviewTree.tree?.findDocument(closingDocumentId) ?? null;
        if (file) {
          resolved = {
            projectId: activeMount.targetSpaceId,
            destination: {
              kind: "document",
              scheme: "space",
              mountAlias: activeMount.alias,
              path: file.path,
            },
            workId: null,
            rootThreadId: null,
            tree: mountedReviewTree,
          };
        }
      } else {
        const place = reviewTree.find(closingDocumentId);
        if (place) {
          const owner = ownerOfSource(place.source);
          resolved = {
            projectId,
            destination: {
              kind: "document",
              scheme: place.source.scheme,
              path: place.file.path,
            },
            workId: owner.workId ?? null,
            rootThreadId: owner.rootThreadId ?? null,
            tree: { tree: reviewTree.tree(place.source.id), isComplete: true, isError: false },
          };
        }
      }
    }
    if (!resolved) {
      if (!isComplete || draftItem === undefined) return undefined;
      if (
        endUndecided &&
        standing.kind !== "in-trash" &&
        standing.kind !== "purged" &&
        standing.kind !== "deleted"
      )
        return undefined;
      return { kind: "absent" };
    }
    return resolveReplayAddress({
      ...resolved,
      accountId: user.userId,
      boundDocumentId: closingDocumentId,
    });
  }, [
    addressKind,
    closingDocumentId,
    mountAlias,
    spaceMounts.isLoading,
    selfPersonalMount,
    activeMount,
    mountedReviewTree,
    draftItem,
    withdrawnHere,
    reviewTree,
    endUndecided,
    standing.kind,
    projectId,
    user.userId,
  ]);
  const editorDrafts = listedDrafts;
  const openContext = useMemo(
    () =>
      createEditorDocumentCommand({
        accountId: user.userId,
        projectId,
        read: () => ({ ...latest.current, addressDocumentId: addressDocumentIdRef.current }),
        presented: () => presented?.documents(projectId) ?? [],
      }),
    [presented, projectId, user.userId],
  );
  const coordinator = useContextRemovalCoordinator();
  const holding = replayAddress?.kind === "held" ? boundDocumentId : null;
  const goingBackId = holding ?? markedId ?? closingDocumentId ?? null;
  const retained = useSyncExternalStore(
    coordinator.subscribe,
    () => !!goingBackId && coordinator.isGoingBack(projectId, goingBackId),
  );
  const heldOutcome: "follow" | "trash" | "wait" | null = !holding
    ? null
    : movedTo
      ? "follow"
      : standing.kind === "in-trash" || standing.kind === "purged" || standing.kind === "deleted"
        ? retained
          ? "wait"
          : "trash"
        : "wait";
  const routeTrashed = heldOutcome === "trash" ? holding : null;
  const heldAttempt =
    heldOutcome === "follow" && documentDestination && movedTo
      ? `${holding}|${documentDestination.scheme}|${documentDestination.path}|${movedTo.file.uri}`
      : null;
  useEffect(() => {
    if (!heldAttempt || !holding || !movedTo) return;
    // A plain ticket: a delayed repair must not retire the writer's pending navigation.
    const navigation = latest.current.navigation;
    const ticket = navigation?.capture();
    const current = () => !!ticket && !!navigation?.isCurrent(ticket);
    const located = treeRouteLocation(movedTo.file.uri);
    if (!located) return;
    const owner = ownerOfSource(movedTo.source);
    void openContext(
      contextRouteRequest({
        scheme: located.scheme,
        path: located.path,
        workId: owner.workId,
        rootThreadId: owner.rootThreadId,
        documentId: holding,
      }),
      { replace: true, isCurrent: current },
    );
  }, [heldAttempt]);
  const answer = addressKind === "plain" ? replayAddress : draftAddress;
  const documentResult: DocumentAddressResult | undefined = retained
    ? undefined
    : answer?.kind === "found"
      ? answer.result
      : answer?.kind === "absent"
        ? { kind: "unavailable" }
        : undefined;
  const draftOnly = withdrawnHere || (!!itemKey && !!draftOnlyTarget(documentResult, editorDrafts));
  const addressedNow = addressedDocument(
    address,
    documentResult,
    answer?.kind === "found" ? answer.file : undefined,
    draftOnly,
  );
  const addressedKey = JSON.stringify(addressedNow);
  const addressed = useMemo(() => addressedNow, [addressedKey]);
  const draftOnlyId =
    addressed && (withdrawnHere || isDraftOnly(addressed.document.documentId))
      ? addressed.document.documentId
      : null;
  latest.current = {
    address,
    location,
    navigation,
    editorWorkId: workId,
    documentTree,
    draftOnlyId,
  };
  const addressDocumentId =
    documentResult && documentResult.kind !== "unavailable"
      ? documentResult.document.documentId
      : undefined;
  addressDocumentIdRef.current = addressDocumentId;
  useLayoutEffect(() => {
    if (!routePlace || !addressDocumentId || !navigation || markedId === addressDocumentId) return;
    const ticket = navigation.captureForEntry(location.state.__TSR_key ?? "");
    if (ticket)
      void navigation.replaceIfCurrent(
        ticket,
        address,
        routeDocumentMark(routePlace, addressDocumentId),
      );
  }, [routePlace, addressDocumentId, markedId, navigation, location]);
  const presentedDestination = routeTrashed ? null : documentDestination;
  const addressFailed =
    addressKind === "plain"
      ? addressTree.isError
      : mountAlias
        ? mountedReviewTree.isError
        : reviewTree.isError;
  const documentIssue: ProjectRouteIssue | undefined = !presentedDestination
    ? undefined
    : !documentResult
      ? addressFailed
        ? "error"
        : "loading"
      : documentResult.kind === "unavailable"
        ? "unavailable"
        : undefined;
  const removedDocumentId =
    documentIssue === "unavailable" && address.itemKey ? (closingDocumentId ?? null) : null;
  const removalNow = removedDocumentId ? removalAnswer(standing) : undefined;
  const inDraftFile =
    documentIssue === "unavailable" && addressKind === "plain" && documentDestination
      ? draftOnlyAt(documentDestination, boundDocumentId, listedDrafts)
      : undefined;
  const draftStanding = useDraftStanding(projectId, draftOwner);
  const draftGone =
    !!address.itemKey &&
    (closingDocumentId == null ||
      draftStanding === "gone" ||
      (endUndecided && removalNow?.kind === "available"));
  useLayoutEffect(() => {
    if (!draftGone || !navigation) return;
    const ticket = navigation.captureForEntry(location.state.__TSR_key ?? "");
    if (ticket)
      void navigation.replaceIfCurrent(ticket, withoutDraft(address), { draftEnded: true });
  }, [draftGone, navigation, location, address]);
  const mainIssue = parsed.kind === "invalid" ? "unavailable" : undefined;
  const retryEditorAddress = useCallback(() => {
    editorDrafts.refetch();
    editorScope.retry();
  }, [editorDrafts.refetch, editorScope.retry]);
  const canonicalIssue =
    !itemKey && presentedDestination
      ? canonicalAddressIssue(address, location.href, documentResult)
      : undefined;
  const editorIssue = resourceDestination
    ? "resource-viewing"
    : ((editorScope.status === "ready" ? undefined : editorScope.status) ??
      documentIssue ??
      (itemKey
        ? addressDocumentId
          ? undefined
          : "loading"
        : presentedDestination
          ? canonicalIssue === "loading" &&
            admission?.href === location.href &&
            admission.key === (location.state.__TSR_key ?? "") &&
            documentResult?.kind !== "unavailable" &&
            admission.documentId === documentResult?.document.documentId
            ? admission.issue
            : canonicalIssue
          : undefined));

  async function go(
    next: ProjectAddress,
    options: NavigationOptions,
  ): Promise<NavigationSettlement> {
    if (!navigation) return { kind: "superseded" };
    return navigation.navigate(next, options);
  }
  function toDestination(next: ProjectDestination): ProjectAddress {
    return {
      ...address,
      destination: next,
      itemKey: undefined,
      review: undefined,
      compare: undefined,
      changeId: undefined,
      owner: undefined,
    };
  }
  const setEditorReviewItemKey = useCallback(
    (review: DraftPin | null) => {
      const current = latest.current;
      if (!current.navigation) return;
      if (!review && current.draftOnlyId) {
        coordinator.leaveDraftOnly(projectId, current.draftOnlyId);
        if (coordinator.isGoingBack(projectId, current.draftOnlyId)) return;
      }
      const ticket = current.navigation.capture();
      const { address } = current;
      const next = review
        ? review.itemKey === address.itemKey
          ? address
          : { ...withoutReview(address), itemKey: review.itemKey }
        : withoutDraft(address);
      void current.navigation.replaceIfCurrent(ticket, next);
    },
    [coordinator, projectId],
  );
  const { history } = useRouter();
  const reviewControls = useMemo<MainReviewControls>(
    () => ({
      close: () => {
        const { navigation, address } = latest.current;
        if (!navigation || !(address.review || address.compare)) return;
        const openedFrom = reviewOpenedFrom(history.location.state);
        if (openedFrom && openedFrom === addressDocumentIdRef.current) {
          history.back();
          return;
        }
        void navigation.replaceIfCurrent(navigation.capture(), withoutReview(address));
      },
      focus: (changeId) => {
        const { navigation, address } = latest.current;
        if (!navigation || !(address.review || address.compare) || address.changeId === changeId)
          return;
        void navigation.replaceIfCurrent(navigation.capture(), { ...address, changeId });
      },
    }),
    [history],
  );
  const openTrashed = useCallback<TrashNavigation["open"]>(async (documentId, options) => {
    const { navigation, address } = latest.current;
    if (!navigation) return { kind: "superseded" };
    return navigation.navigate(
      {
        projectId: address.projectId,
        destination: { kind: "trashed", documentId },
        ...(address.settings ? { settings: address.settings } : {}),
      },
      { replace: options?.replace ?? false },
    );
  }, []);
  const shownTrashed =
    destination.kind === "trashed" ? destination.documentId : (routeTrashed ?? undefined);
  const trash = useMemo<TrashNavigation>(
    () => ({ shown: shownTrashed, open: openTrashed }),
    [shownTrashed, openTrashed],
  );
  const closeDestination = useCallback(
    (target: ContextRouteRequest | { kind: "clear" }, prepared: PreparedWorkspaceNavigation) => {
      const current = latest.current;
      if (!current.navigation) return Promise.resolve({ kind: "superseded" as const });
      const next =
        "kind" in target
          ? { ...current.address, destination: { kind: "editor" as const } }
          : prepareEditorDestination(current.address, target);
      return current.navigation.transition(next, { replace: true }, prepared);
    },
    [workId],
  );

  const routeCommands: ProjectRouteCommands = {
    showEditorRecents: (options) => {
      const onChooser =
        destination.kind === "editor" &&
        (!("meridianProjectSelection" in location.state) ||
          location.state.meridianProjectSelection == null);
      return onChooser
        ? Promise.resolve({ kind: "applied" } as const)
        : go(toDestination({ kind: "editor" }), options);
    },
  };
  const activeContextScheme =
    routeTrashed || destination.kind !== "document" ? null : destination.scheme;
  const activeContextPath = presentedDestination ? `/${presentedDestination.path}` : null;
  return (
    <ProjectNavigationProvider
      openContextRoute={openContext}
      captureNavigation={captureNavigation}
      trash={trash}
      routeCommands={routeCommands}
    >
      <ChatNavigationProvider value={chat}>
        <ProjectDocumentNavigationProvider
          projectId={projectId}
          captureNavigation={captureNavigation}
        >
          {presentedDestination ? (
            <ProjectAddressDocument
              href={location.href}
              entryKey={location.state.__TSR_key ?? ""}
              address={address}
              result={documentResult}
              draftItemKey={itemKey}
              workId={workId}
              navigation={navigation}
              onAdmission={setAdmission}
            />
          ) : null}
          <ProjectView
            project={project}
            projectId={projectId}
            chatDisplay={chat.display}
            routeLocationKey={location.state.__TSR_key ?? location.href}
            routeIssues={{
              main: mainIssue,
              editor:
                removedDocumentId !== null && removalNow === undefined ? "loading" : editorIssue,
              unavailable:
                removalNow?.kind === "removed" && removedDocumentId
                  ? { kind: "removed", documentId: removedDocumentId }
                  : inDraftFile && listedDrafts.draftId
                    ? { kind: "in-draft", file: inDraftFile, draftId: listedDrafts.draftId }
                    : undefined,
            }}
            onRetryEditorRoute={retryEditorAddress}
            routeCommands={routeCommands}
            contextRemovalRoute={{
              transition: (_id, target, prepared) => closeDestination(target, prepared),
            }}
            routeDocumentId={routeTrashed ? null : boundDocumentId}
            addressedDocument={addressed ?? undefined}
            activeContextScheme={activeContextScheme}
            activeContextMountAlias={presentedDestination?.mountAlias ?? null}
            activeContextWork={locatorOwner.workId ?? null}
            activeContextPath={activeContextPath}
            activeContextChat={locatorOwner.rootThreadId ?? null}
            draftItemKey={itemKey}
            draftOwner={draftOwner}
            reviewing={address.review}
            comparing={address.compare}
            reviewChangeId={address.changeId}
            reviewControls={reviewControls}
            mainAddressDocumentId={addressDocumentId}
            draftAddressAdmission={
              documentIssue === "error"
                ? "failed"
                : documentIssue === "unavailable"
                  ? "unavailable"
                  : addressDocumentId
                    ? followDraft
                      ? "followed"
                      : "admitted"
                    : "pending"
            }
            onOpenContextTarget={openContext}
            onSetEditorDraftItemKey={setEditorReviewItemKey}
          />
        </ProjectDocumentNavigationProvider>
      </ChatNavigationProvider>
    </ProjectNavigationProvider>
  );
}
