import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectListItem } from "@meridian/contracts/projects";
import { shownTitle } from "@meridian/contracts/protocol";
import { useNavigate } from "@tanstack/react-router";
import { useMemo, useSyncExternalStore } from "react";
import {
  getAccountRecentsServerSnapshot,
  getAccountRecentsSnapshot,
  readableRecentPath,
  subscribeAccountRecents,
} from "@/client/recents";
import { Button } from "@/components/ui/button";
import { projectAddressHref } from "@/features/project/routing/project-address";
import { displayProjectTitle } from "@/lib/project-title";
import { formatRelativeTime } from "@/lib/relative-time";
import { SpaceCoverMini } from "./SpaceCover";

type Destination = {
  space: ProjectListItem;
  place: string | null;
  href: string;
  at: string;
};

// Where the writer last was: the document they last opened on this device, unless another
// Space has had activity since, in which case that Space's chats.
function useContinueDestination(spaces: readonly ProjectListItem[]): Destination | null {
  const recents = useSyncExternalStore(
    subscribeAccountRecents,
    getAccountRecentsSnapshot,
    getAccountRecentsServerSnapshot,
  );
  return useMemo(() => {
    const byId = new Map(spaces.map((space) => [space.id, space]));
    const keys = { keyOf: (id: string) => byId.get(id)?.slug ?? id };
    let document: Destination | null = null;
    for (const item of recents.items) {
      const space = byId.get(item.projectId);
      const path = readableRecentPath(item.address.path);
      if (!space || !path || (document && document.at >= item.openedAt)) continue;
      document = {
        space,
        place: shownTitle(item.name, "unknown"),
        at: item.openedAt,
        href: projectAddressHref(
          {
            projectId: space.id,
            destination: { ...item.address, path },
          },
          keys,
        ),
      };
    }
    const active = spaces.reduce<ProjectListItem | null>(
      (latest, space) => (!latest || space.lastActivityAt > latest.lastActivityAt ? space : latest),
      null,
    );
    if (
      document &&
      (!active || active.id === document.space.id || document.at >= active.lastActivityAt)
    )
      return document;
    if (!active) return null;
    return {
      space: active,
      place: null,
      at: active.lastActivityAt,
      href: projectAddressHref({ projectId: active.id, destination: { kind: "chat-home" } }, keys),
    };
  }, [recents.items, spaces]);
}

export function ContinueWriting({
  spaces,
  now,
}: {
  spaces: readonly ProjectListItem[];
  now: number;
}) {
  const destination = useContinueDestination(spaces);
  const navigate = useNavigate();
  if (!destination) return null;
  const title = displayProjectTitle(destination.space.title);
  const when = formatRelativeTime(destination.at, now);
  return (
    <section
      aria-label={t`Continue writing`}
      className="flex items-center gap-4 rounded-xl border border-border-subtle bg-card p-3.5 shadow-raise"
    >
      <SpaceCoverMini id={destination.space.id} title={title} />
      <div className="min-w-0 flex-1">
        <p className="truncate text-sm font-semibold">{title}</p>
        <p className="flex gap-x-2 text-xs text-muted-foreground">
          {destination.place ? <span className="truncate">{destination.place}</span> : null}
          <span className="shrink-0" suppressHydrationWarning>
            {destination.place ? <Trans>Opened {when}</Trans> : <Trans>Active {when}</Trans>}
          </span>
        </p>
      </div>
      <Button asChild>
        <a
          href={destination.href}
          onClick={(event) => {
            if (event.button || event.metaKey || event.ctrlKey || event.shiftKey || event.altKey)
              return;
            event.preventDefault();
            void navigate({ href: destination.href });
          }}
        >
          <Trans>Continue writing</Trans>
        </a>
      </Button>
    </section>
  );
}
