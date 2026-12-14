import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { addressTitle } from "@meridian/contracts";
import { parseToolAddress } from "@meridian/contracts/address";
import { sourcePathOf } from "@meridian/contracts/protocol";
import type { ReactNode } from "react";
import { type LineageKey, useLineageTitle } from "@/client/query/useLineageTitle";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { DialogDescription, DialogFooter } from "@/components/ui/dialog";
import { type LinkFollowOutcome, linkTargetLabel } from "@/core/editor/links";
import {
  documentLocation,
  schemeIcon,
  schemeLabel,
} from "@/features/project/context/context-schemes";
import { useOpenCreatedDocument } from "@/features/project/review-launch";
import type { LinkDocumentRef } from "./follow-link";
import { linkCreationTarget, useCreateLinkedDocument } from "./use-create-linked-document";

export function followOutcomeTitle(outcome: LinkFollowOutcome): ReactNode {
  switch (outcome.state) {
    case "checking":
      return <Trans>Opening the link</Trans>;
    case "failed":
      return <Trans>That link could not be checked</Trans>;
    case "missing": {
      const name = targetName(outcome);
      return linkCreationTarget(outcome.address) ? (
        <Trans>“{name}” doesn't exist yet</Trans>
      ) : (
        <Trans>“{name}” can't be found</Trans>
      );
    }
  }
}

function targetName(outcome: LinkFollowOutcome): string {
  return (outcome.address && addressTitle(outcome.address)) || linkTargetLabel(outcome.target);
}

function TargetLocation({
  outcome,
  projectId,
  scratchRootThreadId,
  description = false,
}: {
  outcome: LinkFollowOutcome;
  projectId: string | null;
  scratchRootThreadId: string | null;
  description?: boolean;
}) {
  const { address, target } = outcome;
  const parsed = address ? parseToolAddress(address) : null;
  const mount = parsed?.mount;
  const lineageKey: LineageKey | null =
    mount?.kind === "scratch" && mount.owner?.kind === "chat"
      ? { rootThreadRef: mount.owner.chatRef }
      : mount?.kind === "scratch" && !mount.owner && scratchRootThreadId
        ? { rootThreadId: scratchRootThreadId }
        : null;
  const lineageRef = lineageKey !== null;
  const chatTitle = useLineageTitle(projectId, lineageKey);
  const Location = description ? DialogDescription : "p";
  const locationInTree = parsed && sourcePathOf(parsed);
  if (!locationInTree) {
    return (
      <Location className="break-words text-muted-foreground text-xs">
        {linkTargetLabel(target)}
      </Location>
    );
  }
  const { scheme, path } = locationInTree;
  const folder = path.split("/").slice(0, -1).join("/");
  const location = lineageRef
    ? [chatTitle ? t`Scratch for ${chatTitle}` : t`Scratch`, folder].filter(Boolean).join("/")
    : documentLocation(scheme, folder);
  if (!location) {
    return description ? (
      <DialogDescription className="sr-only">{schemeLabel(scheme)}</DialogDescription>
    ) : null;
  }
  const Icon = schemeIcon(scheme);
  return (
    <Location
      title={lineageRef ? undefined : (address ?? undefined)}
      className="flex items-center gap-1.5 text-muted-foreground text-xs"
    >
      <Icon aria-hidden className="size-3.5 shrink-0" />
      <span className="truncate">{location}</span>
    </Location>
  );
}

export function FollowOutcomeContent({
  outcome,
  projectId,
  scratchWorkId = null,
  scratchRootThreadId = null,
  opener,
  onClose,
  onRetry,
  onOpen,
}: {
  outcome: LinkFollowOutcome;
  projectId: string | null;
  scratchWorkId?: string | null;
  scratchRootThreadId?: string | null;
  opener?: string;
  onClose: () => void;
  onRetry: () => void;
  onOpen: (document: LinkDocumentRef) => unknown;
}) {
  const rawCreation = outcome.state === "missing" ? linkCreationTarget(outcome.address) : null;
  const {
    create,
    failed: failedToCreate,
    hasScratchTarget,
  } = useCreateLinkedDocument(projectId, {
    scratch: {
      workId: scratchWorkId,
      rootThreadId: scratchRootThreadId,
      owner: rawCreation?.scratchOwner,
    },
  });
  const openCreated = useOpenCreatedDocument();
  const creation =
    rawCreation && (rawCreation.scheme !== "scratch" || hasScratchTarget) ? rawCreation : null;
  const name = outcome.state === "missing" ? targetName(outcome) : "";

  return (
    <>
      {creation ? null : (
        <DialogDescription>
          {outcome.state === "checking" ? (
            <Trans>Looking…</Trans>
          ) : outcome.state === "failed" ? (
            <Trans>Space unavailable</Trans>
          ) : (
            <Trans>Not found</Trans>
          )}
        </DialogDescription>
      )}

      <TargetLocation
        outcome={outcome}
        projectId={projectId}
        scratchRootThreadId={scratchRootThreadId}
        description={creation !== null}
      />

      {failedToCreate ? (
        <InlineErrorRow message={<Trans>Couldn't create</Trans>} className="p-0" />
      ) : null}

      <DialogFooter>
        <Button type="button" variant="ghost" size="sm" onClick={onClose}>
          {outcome.state === "checking" ? t`Cancel` : t`Close`}
        </Button>
        {outcome.state === "failed" ? (
          <Button type="button" size="sm" onClick={onRetry}>
            {t`Try again`}
          </Button>
        ) : null}
        {creation ? (
          <Button
            type="button"
            size="sm"
            onClick={async () => {
              const made = create(creation);
              if (!made) return;
              onClose();
              const documentId = made.node;
              const document = {
                documentId,
                contextLocation: { scheme: creation.scheme, path: made.path },
                ...(opener ? { opener } : {}),
              };
              await openCreated(document, async () => {
                await onOpen({ documentId, focus: true });
              });
            }}
          >
            {t`Create “${name}”`}
          </Button>
        ) : null}
      </DialogFooter>
    </>
  );
}
