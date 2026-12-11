import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { OutputAccess } from "@meridian/contracts/outputs";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Globe, Link2, Lock, type LucideIcon, Plus } from "lucide-react";
import { useEffect, useState } from "react";
import { useOutputs } from "@/client/query/useOutputs";
import { useProjectListStatus } from "@/client/query/useProjectList";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { ListSection } from "@/components/ui/list-section";
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";
import { CreateOutputDialog } from "./CreateOutputDialog";
import { OutputDetailPane, type OutputDetailTab } from "./OutputDetailPane";
import { outputAccessLabel, outputKindShortLabel } from "./output-labels";

function accessIcon(access: OutputAccess): LucideIcon {
  switch (access) {
    case "public":
      return Globe;
    case "unlisted":
      return Link2;
    case "invite-only":
      return Lock;
  }
}

export function OutputsPage({ projectId }: { projectId: string }) {
  const { projects } = useProjectListStatus();
  const project = projects?.find((entry) => entry.id === projectId) ?? null;
  const { canEditSpace, canCommentSpace, isLoaded: roleLoaded } = useSpaceRole(projectId);
  const { outputs, isLoading, isError, refetch } = useOutputs(projectId, {
    enabled: !roleLoaded || canCommentSpace,
  });

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const [creating, setCreating] = useState(false);
  const [initialTab, setInitialTab] = useState<OutputDetailTab | undefined>(undefined);

  useEffect(() => {
    if (outputs.length === 0) {
      setSelectedId(null);
      setMobileDetailOpen(false);
      return;
    }
    if (!selectedId || !outputs.some((item) => item.id === selectedId)) {
      setSelectedId(outputs[0].id);
    }
  }, [outputs, selectedId]);

  const selectedOutput = outputs.find((item) => item.id === selectedId) ?? null;

  if (roleLoaded && !canCommentSpace) {
    return (
      <main className="flex h-svh flex-col bg-chrome">
        <header className="flex h-(--band-height) shrink-0 items-center gap-3 border-b border-border-subtle px-4">
          <Link
            to="/spaces/$projectId"
            params={{ projectId }}
            className="focus-ring inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-ink-fill hover:text-foreground"
          >
            <ArrowLeft className="size-4" aria-hidden />
            <span className="truncate">{project?.title ?? t`Space`}</span>
          </Link>
        </header>
        <div className="grid flex-1 place-items-center p-6">
          <p className="text-sm text-muted-foreground">
            <Trans>You don't have access to outputs in this space.</Trans>
          </p>
        </div>
      </main>
    );
  }

  return (
    <main className="flex h-svh max-h-svh flex-col overflow-hidden bg-chrome">
      <header className="flex h-(--band-height) shrink-0 items-center justify-between gap-3 border-b border-border-subtle px-4">
        <div className="flex min-w-0 items-center gap-3">
          {mobileDetailOpen ? (
            <button
              type="button"
              onClick={() => setMobileDetailOpen(false)}
              className="focus-ring inline-flex items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-ink-fill hover:text-foreground md:hidden"
            >
              <ArrowLeft className="size-4" aria-hidden />
              <Trans>Outputs</Trans>
            </button>
          ) : null}
          <Link
            to="/spaces/$projectId"
            params={{ projectId }}
            className={cn(
              "focus-ring inline-flex min-w-0 items-center gap-1.5 rounded-md px-2 py-1 text-sm text-muted-foreground hover:bg-ink-fill hover:text-foreground",
              mobileDetailOpen && "hidden md:inline-flex",
            )}
          >
            <ArrowLeft className="size-4 shrink-0" aria-hidden />
            <span className="truncate">{project?.title ?? t`Space`}</span>
          </Link>
          <h1
            className={cn(
              "text-sm font-semibold text-foreground",
              mobileDetailOpen && "hidden md:block",
            )}
          >
            <Trans>Outputs</Trans>
          </h1>
        </div>

        {canEditSpace ? (
          <Button type="button" size="sm" onClick={() => setCreating(true)}>
            <Plus className="size-3.5" aria-hidden />
            <Trans>New output</Trans>
          </Button>
        ) : null}
      </header>

      <div className="flex min-h-0 flex-1 overflow-hidden">
        <aside
          aria-label={t`Outputs`}
          className={cn(
            "flex w-full shrink-0 flex-col overflow-y-auto border-r border-border-subtle bg-chrome md:w-64",
            mobileDetailOpen && "hidden md:flex",
          )}
        >
          <ListSection label={t`Outputs`} level={2}>
            {isError ? (
              <InlineErrorRow message={t`Couldn't load outputs.`} onRetry={() => void refetch()} />
            ) : isLoading ? (
              <ListLine status>
                <Trans>Loading outputs…</Trans>
              </ListLine>
            ) : outputs.length === 0 ? (
              <ListLine>
                <Trans>No outputs yet.</Trans>
              </ListLine>
            ) : (
              <div className="flex flex-col gap-0.5">
                {outputs.map((item) => (
                  <ListRow
                    key={item.id}
                    icon={accessIcon(item.access)}
                    title={item.title}
                    meta={`${outputKindShortLabel(item.kind)} · ${outputAccessLabel(item.access)}`}
                    current={item.id === selectedId ? "page" : false}
                    onOpen={() => {
                      setSelectedId(item.id);
                      setInitialTab(undefined);
                      setMobileDetailOpen(true);
                    }}
                  />
                ))}
              </div>
            )}
          </ListSection>
        </aside>

        <section
          className={cn(
            "min-h-0 flex-1 overflow-y-auto bg-paper",
            !mobileDetailOpen && outputs.length > 0 && "hidden md:block",
          )}
        >
          {selectedOutput ? (
            <OutputDetailPane
              key={selectedOutput.id}
              projectId={projectId}
              output={selectedOutput}
              canEdit={canEditSpace}
              initialTab={initialTab}
              onRevoked={() => {
                setSelectedId(null);
                setMobileDetailOpen(false);
              }}
            />
          ) : !isLoading && !isError ? (
            <div className="flex h-full flex-col items-center justify-center gap-3 p-8 text-center">
              <h2 className={role.sectionHeading}>
                <Trans>No outputs yet</Trans>
              </h2>
              {canEditSpace ? (
                <>
                  <p className="max-w-sm text-sm text-muted-foreground">
                    <Trans>
                      Share chapters for review, publish a serial or blog, or export a bundle.
                    </Trans>
                  </p>
                  <Button type="button" size="sm" onClick={() => setCreating(true)}>
                    <Plus className="size-3.5" aria-hidden />
                    <Trans>New output</Trans>
                  </Button>
                </>
              ) : null}
            </div>
          ) : null}
        </section>
      </div>

      {creating ? (
        <CreateOutputDialog
          projectId={projectId}
          onClose={() => setCreating(false)}
          onCreated={(created) => {
            setCreating(false);
            setSelectedId(created.id);
            setInitialTab("content");
            setMobileDetailOpen(true);
          }}
        />
      ) : null}
    </main>
  );
}
