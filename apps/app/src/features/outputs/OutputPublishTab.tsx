import { t } from "@lingui/core/macro";
import { Plural, Trans } from "@lingui/react/macro";
import type {
  OutputAccess,
  OutputTargetSummary,
  SpaceSnapshotSummary,
} from "@meridian/contracts/outputs";
import { AlertTriangle, History, Trash2 } from "lucide-react";
import { useEffect, useState } from "react";
import { httpErrorStatus } from "@/client/api/http-client";
import { useRevokeOutput, useUpdateOutput } from "@/client/query/useOutputs";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { ListSection } from "@/components/ui/list-section";
import { role } from "@/components/ui/roles";
import { useClock } from "@/hooks/use-clock";
import { formatRelativeTime } from "@/lib/relative-time";
import { buildOutputConfig, OutputSettingsFields } from "./OutputSettingsFields";
import { OUTPUT_SLUG_PATTERN, supportsComments } from "./output-labels";

export function OutputPublishTab({
  projectId,
  output,
  snapshots,
  snapshotsLoading,
  snapshotsError,
  onRetrySnapshots,
  canEdit,
  canPublish,
  publishDisabledReason,
  isPublishing,
  onPublish,
  onRevoked,
}: {
  projectId: string;
  output: OutputTargetSummary;
  snapshots: readonly SpaceSnapshotSummary[];
  snapshotsLoading: boolean;
  snapshotsError: boolean;
  onRetrySnapshots: () => void;
  canEdit: boolean;
  canPublish: boolean;
  publishDisabledReason?: string;
  isPublishing: boolean;
  onPublish: () => void;
  onRevoked: () => void;
}) {
  const updateOutput = useUpdateOutput(projectId, output.id);
  const revokeOutput = useRevokeOutput(projectId);

  const [title, setTitle] = useState(output.title);
  const [access, setAccess] = useState<OutputAccess>(output.access);
  const [slug, setSlug] = useState(output.slug ?? "");
  const [allowComments, setAllowComments] = useState(output.config.allowComments ?? true);
  const [description, setDescription] = useState(output.config.description ?? "");
  const [entryPath, setEntryPath] = useState(output.config.entryPath ?? "");
  const [settingsError, setSettingsError] = useState<string | null>(null);
  const [confirmingRevoke, setConfirmingRevoke] = useState(false);

  useEffect(() => {
    setTitle(output.title);
    setAccess(output.access);
    setSlug(output.slug ?? "");
    setAllowComments(output.config.allowComments ?? true);
    setDescription(output.config.description ?? "");
    setEntryPath(output.config.entryPath ?? "");
    setSettingsError(null);
    setConfirmingRevoke(false);
  }, [output]);

  const currentSnapshot =
    snapshots.find((snap) => snap.id === output.publishedSnapshotId) ?? snapshots[0] ?? null;

  const now = useClock(30_000);

  const normalizedSlug = slug.trim().toLowerCase();
  const slugInvalid = access === "public" && !OUTPUT_SLUG_PATTERN.test(normalizedSlug);

  const settingsDirty =
    title.trim() !== output.title ||
    access !== output.access ||
    (access === "public" ? normalizedSlug : null) !== output.slug ||
    (supportsComments(output.kind) && allowComments !== (output.config.allowComments ?? true)) ||
    (description.trim() || undefined) !== (output.config.description?.trim() || undefined) ||
    (output.kind === "web-game" &&
      (entryPath.trim() || undefined) !== (output.config.entryPath?.trim() || undefined));

  const handleSaveSettings = (event: React.FormEvent) => {
    event.preventDefault();
    if (!title.trim()) {
      setSettingsError(t`Enter a title.`);
      return;
    }
    if (slugInvalid) {
      setSettingsError(t`Use lowercase letters, numbers, and hyphens for the address.`);
      return;
    }
    setSettingsError(null);
    const config = buildOutputConfig({
      kind: output.kind,
      allowComments,
      description,
      entryPath,
    });

    void updateOutput
      .mutateAsync({
        title: title.trim(),
        access,
        slug: access === "public" ? normalizedSlug : null,
        config,
      })
      .catch((error) => {
        if (httpErrorStatus(error) === 409) {
          setSettingsError(t`That public address is already in use.`);
          return;
        }
        notifyFailure({
          key: `output-update:${output.id}`,
          title: t`Couldn't save`,
          detail: error,
        });
      });
  };

  const handleRevoke = () => {
    void revokeOutput.mutateAsync(output.id).then(
      () => {
        onRevoked();
      },
      (error) => {
        notifyFailure({
          key: `output-revoke:${output.id}`,
          title: t`Couldn't revoke`,
          detail: error,
        });
      },
    );
  };

  return (
    <div className="flex flex-col gap-6">
      <section className="flex flex-col gap-3 rounded-lg border border-border-subtle bg-background p-4">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-col gap-1">
            <h3 className={role.sectionHeading}>
              {currentSnapshot ? (
                <Trans>Published snapshot v{currentSnapshot.versionNumber}</Trans>
              ) : (
                <Trans>Not published yet</Trans>
              )}
            </h3>
            {currentSnapshot ? (
              <span suppressHydrationWarning className={role.rowSecondary}>
                {formatRelativeTime(currentSnapshot.createdAt, now)}
              </span>
            ) : null}
          </div>
          {canEdit ? (
            <span title={!canPublish ? publishDisabledReason : undefined}>
              <Button
                type="button"
                size="sm"
                disabled={!canPublish || isPublishing}
                onClick={onPublish}
              >
                {isPublishing ? <Trans>Publishing…</Trans> : <Trans>Publish snapshot</Trans>}
              </Button>
            </span>
          ) : null}
        </div>

        {currentSnapshot && currentSnapshot.manifest.excludedLinkCount > 0 ? (
          <div className="flex items-center gap-2 rounded-md border border-warning/40 bg-warning-tint px-2.5 py-1.5 text-xs text-warning-ink">
            <AlertTriangle className="size-3.5 shrink-0" aria-hidden />
            <Plural
              value={currentSnapshot.manifest.excludedLinkCount}
              one="# link to excluded files removed"
              other="# links to excluded files removed"
            />
          </div>
        ) : null}

        {currentSnapshot && currentSnapshot.manifest.mountedSpaces.length > 0 ? (
          <div className="flex flex-wrap items-center gap-2 pt-1">
            <span className={role.rowSecondary}>
              <Trans>Attached spaces</Trans>
            </span>
            {currentSnapshot.manifest.mountedSpaces.map((mounted) => (
              <Chip key={mounted.spaceId} kind="label">
                {mounted.title}
              </Chip>
            ))}
          </div>
        ) : null}
      </section>

      <ListSection label={t`Version history`} level={2}>
        {snapshotsError ? (
          <InlineErrorRow message={t`Couldn't load snapshots.`} onRetry={onRetrySnapshots} />
        ) : snapshotsLoading ? (
          <ListLine status>
            <Trans>Loading snapshots…</Trans>
          </ListLine>
        ) : snapshots.length === 0 ? (
          <ListLine>
            <Trans>No snapshots published yet.</Trans>
          </ListLine>
        ) : (
          <div className="flex flex-col gap-0.5">
            {snapshots.map((snapshot) => (
              <ListRow
                key={snapshot.id}
                icon={History}
                title={`v${snapshot.versionNumber}`}
                meta={
                  <span suppressHydrationWarning>
                    {formatRelativeTime(snapshot.createdAt, now)}
                  </span>
                }
                trailing={
                  <div className="flex items-center gap-1.5">
                    {snapshot.manifest.excludedLinkCount > 0 ? (
                      <Chip kind="state" tone="warning">
                        <Plural
                          value={snapshot.manifest.excludedLinkCount}
                          one="# link removed"
                          other="# links removed"
                        />
                      </Chip>
                    ) : null}
                    {snapshot.id === output.publishedSnapshotId ? (
                      <Chip kind="state" tone="jade">
                        <Trans>Live</Trans>
                      </Chip>
                    ) : null}
                  </div>
                }
              />
            ))}
          </div>
        )}
      </ListSection>

      {canEdit ? (
        <>
          <form
            onSubmit={handleSaveSettings}
            className="flex flex-col gap-4 rounded-lg border border-border-subtle bg-background p-4"
          >
            <h3 className={role.groupLabel}>
              <Trans>Settings</Trans>
            </h3>

            <OutputSettingsFields
              kind={output.kind}
              title={title}
              onTitleChange={setTitle}
              access={access}
              onAccessChange={setAccess}
              slug={slug}
              onSlugChange={setSlug}
              slugInvalid={slugInvalid}
              allowComments={allowComments}
              onAllowCommentsChange={setAllowComments}
              entryPath={entryPath}
              onEntryPathChange={setEntryPath}
              description={description}
              onDescriptionChange={setDescription}
            />

            {settingsError ? <InlineErrorRow message={settingsError} /> : null}

            <div className="flex justify-end">
              <Button type="submit" size="sm" disabled={!settingsDirty || updateOutput.isPending}>
                {updateOutput.isPending ? <Trans>Saving…</Trans> : <Trans>Save changes</Trans>}
              </Button>
            </div>
          </form>

          <section className="flex flex-col gap-3 rounded-lg border border-destructive/30 bg-background p-4">
            {confirmingRevoke ? (
              <>
                <p className="text-sm text-foreground">
                  <Trans>
                    Revoke this output? All public and reviewer links will stop working immediately.
                  </Trans>
                </p>
                <div className="flex items-center gap-2">
                  <Button
                    type="button"
                    size="sm"
                    variant="destructive"
                    disabled={revokeOutput.isPending}
                    onClick={handleRevoke}
                  >
                    {revokeOutput.isPending ? (
                      <Trans>Revoking…</Trans>
                    ) : (
                      <Trans>Revoke output</Trans>
                    )}
                  </Button>
                  <Button
                    type="button"
                    size="sm"
                    variant="quiet"
                    onClick={() => setConfirmingRevoke(false)}
                  >
                    <Trans>Cancel</Trans>
                  </Button>
                </div>
              </>
            ) : (
              <div className="flex items-center justify-between gap-3">
                <span className="text-sm font-medium text-foreground">
                  <Trans>Revoke output</Trans>
                </span>
                <Button
                  type="button"
                  size="sm"
                  variant="destructive"
                  onClick={() => setConfirmingRevoke(true)}
                >
                  <Trash2 className="size-3.5" aria-hidden />
                  <Trans>Revoke output</Trans>
                </Button>
              </div>
            )}
          </section>
        </>
      ) : null}
    </div>
  );
}
