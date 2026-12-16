import { Trans } from "@lingui/react/macro";
import { useEffect, useState } from "react";

import { workClosedSentence } from "@/client/query/owner-fate-copy";
import type { DocumentSession, DocumentSessionSnapshot } from "@/core/editor/document-session";

const OFFLINE_GRACE_MS = 2_000;
const SAVED_CONFIRMATION_VISIBLE_MS = 3_000;

type OutagePhase = "idle" | "grace" | "awaiting" | "confirmed";

function nextPhase(
  phase: OutagePhase,
  snapshot: DocumentSessionSnapshot,
  deliverable: boolean,
  hasUnsent: boolean,
): OutagePhase {
  if (!deliverable) return "idle";
  if (snapshot.status === "offline") {
    if (phase === "awaiting" || hasUnsent) return "awaiting";
    return "grace";
  }
  if (phase === "idle" || phase === "grace") return "idle";
  if (phase === "awaiting") return snapshot.serverHasLocalChanges ? "confirmed" : "awaiting";
  if (snapshot.status !== "synced") return "awaiting";
  return snapshot.serverHasLocalChanges ? "confirmed" : "idle";
}

type Tracked = {
  session: DocumentSession;
  snapshot: DocumentSessionSnapshot;
  phase: OutagePhase;
};

function trackSession(session: DocumentSession): Tracked {
  const snapshot = session.getSnapshot();
  return {
    session,
    snapshot,
    phase: nextPhase(
      "idle",
      snapshot,
      session.canDeliverUnsentEdits(),
      session.unacknowledgedVersion().size > 0,
    ),
  };
}

export function SyncStatus({ session }: { session: DocumentSession }) {
  const [stored, setStored] = useState<Tracked>(() => trackSession(session));

  let tracked = stored;
  if (stored.session !== session) {
    tracked = trackSession(session);
    setStored(tracked);
  }
  const { snapshot, phase } = tracked;

  useEffect(
    () =>
      session.subscribe((next) => {
        const deliverable = session.canDeliverUnsentEdits();
        const hasUnsent = session.unacknowledgedVersion().size > 0;
        setStored((current) =>
          current.session === session
            ? {
                session,
                snapshot: next,
                phase: nextPhase(current.phase, next, deliverable, hasUnsent),
              }
            : current,
        );
      }),
    [session],
  );

  useEffect(() => {
    if (phase !== "grace") return;
    const timer = setTimeout(
      () =>
        setStored((current) =>
          current.session === session && current.phase === "grace"
            ? { ...current, phase: "awaiting" }
            : current,
        ),
      OFFLINE_GRACE_MS,
    );
    return () => clearTimeout(timer);
  }, [phase, session]);

  useEffect(() => {
    if (phase !== "confirmed") return;
    const timer = setTimeout(
      () =>
        setStored((current) =>
          current.session === session ? { ...current, phase: "idle" } : current,
        ),
      SAVED_CONFIRMATION_VISIBLE_MS,
    );
    return () => clearTimeout(timer);
  }, [phase, session]);

  const removed =
    snapshot.connectionState?.kind === "reset" &&
    snapshot.connectionState.disposition === "removed";
  const label = removed ? null : snapshot.status === "destroyed" ? (
    <Trans>Closed</Trans>
  ) : snapshot.status === "access-lost" ? (
    <Trans>Access lost (not saving to the server)</Trans>
  ) : snapshot.readOnlyWhy ? (
    workClosedSentence(snapshot.readOnlyWhy)
  ) : snapshot.saveFailed ? (
    <Trans>Not saved to the server (retrying)</Trans>
  ) : phase === "awaiting" ? (
    <Trans>Saved locally (offline)</Trans>
  ) : phase === "confirmed" ? (
    <Trans>Back online (all changes saved)</Trans>
  ) : null;
  if (!label) return null;

  return (
    <div
      className={
        snapshot.saveFailed
          ? "inline-flex items-center gap-1.5 font-medium text-destructive"
          : "inline-flex items-center gap-1.5 font-medium"
      }
      role="status"
      aria-live="polite"
    >
      <span aria-hidden className="size-1.5 rounded-full bg-current" />
      {label}
    </div>
  );
}
