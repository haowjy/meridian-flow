import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { BookOpen, Plus } from "lucide-react";
import { useProjectListStatus } from "@/client/query/useProjectList";
import { AppStatus } from "@/components/app/AppStatus";
import { MeridianMark } from "@/components/app/MeridianMark";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";
import { AccountMenu } from "@/features/account/AccountMenu";
import { preloadProjectWorkspace } from "@/features/project/preload-project-workspace";
import { useClock } from "@/hooks/use-clock";
import { formatRelativeTime } from "@/lib/date-groups";
import { displayProjectTitle } from "@/lib/project-title";
import { cn } from "@/lib/utils";

export function ProjectLibrary() {
  const { projects, isError, refetch } = useProjectListStatus();
  const now = useClock(30_000);

  return (
    <main className="app-scroll h-full bg-chrome text-foreground">
      <div className="mx-auto max-w-5xl px-5 pb-14 sm:px-8">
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
            <div className="max-w-48">
              <AccountMenu />
            </div>
          </div>
        </header>

        <div className="mx-auto max-w-4xl pt-4 sm:pt-5">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <h1 className={cn(role.pageHeading, "text-balance")}>
              <Trans>Your projects</Trans>
            </h1>
            <Button asChild size="sm">
              <Link to="/projects/new" preload="render">
                <Plus aria-hidden /> <Trans>Create project</Trans>
              </Link>
            </Button>
          </div>

          {isError && !projects?.length ? (
            <div className="mt-10" role="alert">
              <p className="text-sm">
                <Trans>Projects couldn’t load.</Trans>
              </p>
              <Button className="mt-3" variant="outline" onClick={() => void refetch()}>
                <Trans>Retry loading</Trans>
              </Button>
            </div>
          ) : projects === null ? (
            <p className={cn("mt-10", role.emptyLine)} role="status">
              <Trans>Loading projects…</Trans>
            </p>
          ) : projects.length === 0 ? (
            <div className="mt-10 border-t border-border py-9">
              <h2 className={role.sectionHeading}>
                <Trans>No projects yet</Trans>
              </h2>
              <Button asChild className="mt-4">
                <Link to="/projects/new" preload="render">
                  <Plus aria-hidden /> <Trans>Create your first project</Trans>
                </Link>
              </Button>
            </div>
          ) : (
            <section className="mt-4" aria-label={t`Projects`}>
              {isError && (
                <div className="mb-5 flex items-center gap-3 text-sm" role="status">
                  <span>
                    <Trans>Projects couldn’t refresh. Showing saved results.</Trans>
                  </span>
                  <Button variant="outline" size="sm" onClick={() => void refetch()}>
                    <Trans>Retry loading</Trans>
                  </Button>
                </div>
              )}
              <ul className="grid grid-cols-2 gap-4 sm:grid-cols-3 lg:grid-cols-4">
                {projects.map((project) => {
                  const title = displayProjectTitle(project.title);
                  const { documentCount: documents, wordCount: words } = project;
                  return (
                    <li key={project.id} className="min-w-0">
                      <Link
                        to="/p/$projectId/$"
                        params={{ projectId: project.id, _splat: "chats" }}
                        onFocus={preloadProjectWorkspace}
                        onMouseEnter={preloadProjectWorkspace}
                        className="group focus-ring block rounded-xl"
                        aria-label={t`Open ${title}`}
                      >
                        <div className="relative flex aspect-[4/5] flex-col justify-between overflow-hidden rounded-xl border border-border bg-paper p-4 pl-6 shadow-xs transition-[transform,box-shadow] ease-out group-hover:-translate-y-0.5 group-hover:shadow-sm group-focus-visible:translate-none motion-reduce:transition-none motion-reduce:transform-none">
                          <span
                            aria-hidden
                            className="pointer-events-none absolute inset-y-0 left-3 w-px bg-border-subtle"
                          />
                          <div aria-hidden className="flex items-center justify-between">
                            <BookOpen className="size-4 text-muted-foreground/60" />
                            <span className="h-px w-8 bg-border-subtle" />
                          </div>
                          <div aria-hidden className="space-y-1.5 opacity-45">
                            <span className="block h-px w-3/4 bg-border" />
                            <span className="block h-px w-1/2 bg-border" />
                          </div>
                        </div>
                      </Link>
                      <div className="mt-2.5 min-w-0">
                        <h3
                          title={title}
                          className="cursor-text select-text truncate text-sm font-semibold text-foreground"
                        >
                          {title}
                        </h3>
                        {documents !== undefined ? (
                          <p
                            suppressHydrationWarning
                            className="mt-0.5 flex flex-wrap gap-x-2 text-xs text-muted-foreground"
                          >
                            {documents === 0 ? (
                              <Trans>Empty</Trans>
                            ) : (
                              <>
                                <span>
                                  {plural(documents, {
                                    one: "# document",
                                    other: "# documents",
                                  })}
                                </span>
                                <span>
                                  {plural(words, {
                                    one: "# word",
                                    other: "# words",
                                  })}
                                </span>
                              </>
                            )}
                          </p>
                        ) : null}
                        {/* The account locale reconciles while streamed route chunks hydrate.
                            This timestamp can differ from the server's English snapshot. */}
                        <p
                          suppressHydrationWarning
                          className="mt-0.5 cursor-text select-text text-xs text-muted-foreground"
                        >
                          {t`Edited ${formatRelativeTime(project.updatedAt, now)}`}
                        </p>
                      </div>
                    </li>
                  );
                })}
              </ul>
            </section>
          )}
        </div>
      </div>
    </main>
  );
}
