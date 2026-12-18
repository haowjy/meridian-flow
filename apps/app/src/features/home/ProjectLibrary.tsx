import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { ProjectListItem } from "@meridian/contracts/projects";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { FolderOpen, Plus } from "lucide-react";
import { Suspense, useRef, useState } from "react";
import { useAccountId } from "@/client/account/account-context";
import { useProjectListStatus } from "@/client/query/useProjectList";
import { AppStatus } from "@/components/app/AppStatus";
import { DelayedContentSkeleton } from "@/components/app/DelayedContentSkeleton";
import { SurfaceLoadFailure } from "@/components/app/LoadFailure";
import { MeridianMark } from "@/components/app/MeridianMark";
import { retryableLazy, SurfaceErrorBoundary } from "@/components/app/SurfaceErrorBoundary";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { role } from "@/components/ui/roles";
import { AccountMenu } from "@/features/account/AccountMenu";
import { preloadProjectWorkspace } from "@/features/project/preload-project-workspace";
import { useClock } from "@/hooks/use-clock";
import { useNarrowViewport } from "@/hooks/use-phone-shell";
import { displayProjectTitle } from "@/lib/project-title";
import { formatRelativeTime } from "@/lib/relative-time";
import { spaceRoleLabel } from "@/lib/space-role";
import { cn } from "@/lib/utils";
import { ContinueWriting } from "./ContinueWriting";
import { SpaceCover } from "./SpaceCover";
import { useYourFilesOpen, writeYourFilesOpen } from "./your-files-open";

const yourFilesPanelLazy = retryableLazy(() =>
  import("./YourFilesPanel").then((m) => ({ default: m.YourFilesPanel })),
);
const LazyYourFilesPanel = yourFilesPanelLazy.Component;

export function ProjectLibrary() {
  const { projects, isError, refetch } = useProjectListStatus();
  const now = useClock(30_000);
  const accountId = useAccountId();
  const wideOpen = useYourFilesOpen(accountId);
  const narrow = useNarrowViewport();
  const [visitOpen, setVisitOpen] = useState<boolean | null>(null);
  const [seenNarrow, setSeenNarrow] = useState(narrow);
  // Narrow screens open on the library first; wide screens remember whether the panel was open.
  const defaultOpen = narrow === null ? false : !narrow && wideOpen;
  // Resizing or rotating across the breakpoint keeps whatever the writer was looking at.
  if (narrow !== seenNarrow) {
    setSeenNarrow(narrow);
    if (seenNarrow !== null && visitOpen === null) setVisitOpen(!seenNarrow && wideOpen);
  }
  const yourFilesOpen = visitOpen ?? defaultOpen;
  const setYourFilesOpen = (open: boolean) => {
    setVisitOpen(open);
    if (narrow === false) writeYourFilesOpen(accountId, open);
  };
  // Personal Space is the writer's own shelf, shown as Your files, never as a Space.
  const personalSpace =
    projects?.find((project) => project.isPersonal && project.role === "owner") ?? null;
  const spaces = projects?.filter((project) => !project.isPersonal) ?? null;
  const showYourFiles = yourFilesOpen && personalSpace !== null;
  const yourFilesButton = useRef<HTMLButtonElement>(null);

  return (
    <div className="flex h-full flex-col bg-chrome text-foreground md:flex-row">
      <main className={cn("app-scroll min-w-0 md:h-full", showYourFiles && "max-md:flex-none")}>
        <div
          className={cn(
            "mx-auto max-w-[60.25rem] px-5 sm:px-8",
            showYourFiles ? "md:pb-14" : "pb-14",
          )}
        >
          <header className="flex items-center justify-between gap-4 py-3">
            <Link
              to="/"
              className="focus-ring flex items-center gap-1 rounded-md text-sm font-semibold tracking-tight"
            >
              <MeridianMark className="size-7" />
              Meridian
            </Link>
            <div className="flex items-center gap-2">
              <AppStatus />
              {personalSpace ? (
                <Button
                  ref={yourFilesButton}
                  variant="quiet"
                  size="sm"
                  aria-pressed={showYourFiles}
                  onClick={() => setYourFilesOpen(!showYourFiles)}
                >
                  <FolderOpen aria-hidden />
                  <Trans>Your files</Trans>
                </Button>
              ) : null}
              <div className="max-w-48">
                <AccountMenu />
              </div>
            </div>
          </header>

          <div className={cn("pt-2", showYourFiles && "hidden md:block")}>
            {isError && !spaces?.length ? (
              <div className="mt-10" role="alert">
                <p className="text-sm">
                  <Trans>Spaces couldn’t load.</Trans>
                </p>
                <Button className="mt-3" variant="outline" onClick={() => void refetch()}>
                  <Trans>Retry loading</Trans>
                </Button>
              </div>
            ) : spaces === null ? (
              <p className={cn("mt-10", role.emptyLine)} role="status">
                <Trans>Loading spaces…</Trans>
              </p>
            ) : (
              <>
                <ContinueWriting spaces={spaces} now={now} />
                {isError ? (
                  <div className="mt-5 flex items-center gap-3 text-sm" role="status">
                    <span>
                      <Trans>Spaces couldn’t refresh. Showing saved results.</Trans>
                    </span>
                    <Button variant="outline" size="sm" onClick={() => void refetch()}>
                      <Trans>Retry loading</Trans>
                    </Button>
                  </div>
                ) : null}
                <SpaceShelves spaces={spaces} now={now} />
              </>
            )}
          </div>
        </div>
      </main>
      {showYourFiles ? (
        <aside className="flex min-h-0 min-w-0 flex-1 flex-col px-2 md:h-full md:w-90 md:flex-none md:shrink-0 md:pl-0">
          <SurfaceErrorBoundary
            onReset={yourFilesPanelLazy.reset}
            fallback={(retry) => (
              <SurfaceLoadFailure title={<Trans>Couldn’t open Your files</Trans>} onRetry={retry} />
            )}
          >
            <Suspense fallback={<DelayedContentSkeleton className="h-full" />}>
              <LazyYourFilesPanel
                personalSpaceId={personalSpace.id}
                onClose={() => {
                  setYourFilesOpen(false);
                  yourFilesButton.current?.focus();
                }}
              />
            </Suspense>
          </SurfaceErrorBoundary>
        </aside>
      ) : null}
    </div>
  );
}

function NewSpaceButton() {
  return (
    <Button asChild size="sm" variant="outline">
      <Link to="/spaces/new" preload="render">
        <Plus aria-hidden /> <Trans>New space</Trans>
      </Link>
    </Button>
  );
}

function SpaceShelves({ spaces, now }: { spaces: readonly ProjectListItem[]; now: number }) {
  const owned = spaces.filter((space) => space.role === "owner");
  const shared = spaces.filter((space) => space.role !== "owner");
  return (
    <>
      <section aria-labelledby="library-spaces" className="mt-8">
        <div className="mb-3 flex flex-wrap items-center justify-between gap-3">
          <h1 id="library-spaces" className={cn(role.pageHeading, "text-balance")}>
            <Trans>Spaces</Trans>
          </h1>
          <NewSpaceButton />
        </div>
        {owned.length === 0 ? (
          <p className={role.emptyLine}>
            <Trans>No spaces yet</Trans>
          </p>
        ) : (
          <SpaceGrid spaces={owned} now={now} />
        )}
      </section>
      {shared.length > 0 ? (
        <section aria-labelledby="library-shared" className="mt-10">
          <h2 id="library-shared" className={cn(role.groupLabel, "mb-3")}>
            <Trans>Shared with me</Trans>
          </h2>
          <SpaceGrid spaces={shared} now={now} />
        </section>
      ) : null}
    </>
  );
}

function SpaceGrid({ spaces, now }: { spaces: readonly ProjectListItem[]; now: number }) {
  const { user } = useAuth();
  const ownerName = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || null;
  return (
    <ul className="grid grid-cols-[repeat(auto-fill,minmax(9rem,1fr))] gap-x-5 gap-y-6">
      {spaces.map((space) => {
        const title = displayProjectTitle(space.title);
        const sharedRole = space.role !== "owner" ? space.role : null;
        const edited = formatRelativeTime(space.updatedAt, now);
        return (
          <li key={space.id} className="min-w-0">
            <Link
              to="/spaces/$projectId/$"
              params={{ projectId: space.id, _splat: "chats" }}
              onFocus={preloadProjectWorkspace}
              onMouseEnter={preloadProjectWorkspace}
              className="group focus-ring block rounded-lg"
              aria-label={t`Open ${title}`}
            >
              <SpaceCover
                id={space.id}
                title={title}
                byline={space.role === "owner" ? ownerName : null}
                className="transition-[transform,box-shadow] ease-out group-hover:-translate-y-0.5 group-hover:shadow-float group-focus-visible:translate-none motion-reduce:transition-none motion-reduce:transform-none"
              />
            </Link>
            <div className="mt-2.5 min-w-0">
              <div className="flex min-w-0 items-center gap-1.5">
                <h3
                  title={title}
                  className="min-w-0 cursor-text select-text truncate text-sm font-semibold text-foreground"
                >
                  {title}
                </h3>
                {sharedRole ? (
                  <Chip kind="state" tone="neutral">
                    {spaceRoleLabel(sharedRole)}
                  </Chip>
                ) : null}
              </div>
              {/* Relative timestamps can cross a minute boundary between SSR and hydration. */}
              <p className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground">
                <span>
                  {space.documentCount === 0
                    ? t`Empty`
                    : plural(space.wordCount, { one: "# word", other: "# words" })}
                </span>
                <span suppressHydrationWarning>{edited}</span>
              </p>
            </div>
          </li>
        );
      })}
    </ul>
  );
}
