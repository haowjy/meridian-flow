import { t } from "@lingui/core/macro";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import {
  useContextRemovalCoordinator,
  useDocumentSessionRegistry,
  useOptionalPresentedDocuments,
  useProjectStandings,
} from "@/client/account/account-context";
import type { ContextRemovalRoutePort } from "@/client/project-shell/context-removal-coordinator";
import { useRecentDocuments } from "@/client/query/useRecentDocuments";
import type { AccountRecentItem } from "@/client/recents";
import { logInAgain } from "@/components/app/AppStatus";
import { dismissFailure, notifyFailure } from "@/components/app/failure-toast";
import { useOpenContextRoute } from "../routing/ProjectNavigationContext";
import { type ListRemovalObserver, observeListRemovals } from "./list-removal-observer";
import { useOpenInEditor } from "./open-project-document";

const SIGN_IN_EXPIRED = "sign-in-expired";

export type ProjectContextRemovalControllerProps = {
  projectId: string;
  editorWorkId: string;
  route: Omit<ContextRemovalRoutePort, "goBack">;
};

export function ProjectContextRemovalController({
  projectId,
  editorWorkId,
  route,
}: ProjectContextRemovalControllerProps) {
  const coordinator = useContextRemovalCoordinator();
  const standings = useProjectStandings();
  const registry = useDocumentSessionRegistry();
  const presented = useOptionalPresentedDocuments();
  const recent = useRecentDocuments(projectId);
  const openDocument = useOpenInEditor(projectId);
  const openRoute = useOpenContextRoute();
  const latest = useRef({ route, recent: recent.documents, openDocument, openRoute, editorWorkId });
  latest.current = { route, recent: recent.documents, openDocument, openRoute, editorWorkId };
  const stableRoute = useMemo<ContextRemovalRoutePort>(
    () => ({
      transition: (projectId, target, prepared) =>
        latest.current.route.transition(projectId, target, prepared),
      goBack: (projectId, documentId, removing, isCurrent) => {
        const { recent, ...ports } = latest.current;
        const toRecents = () =>
          ports.route.transition(
            projectId,
            { kind: "clear" },
            { isCurrent, commit: () => undefined },
          );
        const before = shownBefore(recent, documentId, removing);
        const openBefore = before
          ? ports
              .openDocument({
                documentId: before.documentId,
                workId: ports.editorWorkId ?? undefined,
                to: "main",
                replace: true,
                fallsBack: true,
              })
              .then((outcome) => outcome.kind === "committed")
          : Promise.resolve(false);
        return openBefore
          .then(async (opened) => {
            if (opened && before) return { documentId: before.documentId };
            if (!isCurrent()) return null;
            const settlement = await toRecents();
            if (settlement.kind === "applied") return { documentId: null };
            if (settlement.kind === "failed") reportError(settlement.error);
            return null;
          })
          .catch((error: unknown) => {
            reportError(error);
            return null;
          });
      },
    }),
    [],
  );

  const [_observer, setObserver] = useState<ListRemovalObserver | null>(null);
  useEffect(() => {
    const created = observeListRemovals({
      projectId,
      standings,
      removal: coordinator,
      registry,
      observePresented: presented ? (listener) => presented.subscribe(listener) : undefined,
      signInRequired: () =>
        notifyFailure({
          key: SIGN_IN_EXPIRED,
          title: t`Sign-in expired`,
          action: { label: t`Log in`, run: logInAgain },
        }),
      signInRestored: () => dismissFailure(SIGN_IN_EXPIRED),
    });
    setObserver(created);
    return () => {
      created.stop();
      setObserver(null);
    };
  }, [coordinator, presented, projectId, registry, standings]);

  useLayoutEffect(() => {
    const registration = coordinator.registerRoutePort(projectId, stableRoute);
    return () => registration.release();
  }, [coordinator, projectId, stableRoute]);

  return null;
}

function shownBefore(
  recent: readonly AccountRecentItem[],
  documentId: string,
  removing: readonly string[],
): AccountRecentItem | null {
  const at = recent.findIndex((item) => item.documentId === documentId);
  return (
    recent
      .slice(at + 1)
      .find((item) => item.documentId !== documentId && !removing.includes(item.documentId)) ?? null
  );
}
