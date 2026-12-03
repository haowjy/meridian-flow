import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { OutputTargetSummary, SnapshotNavNode } from "@meridian/contracts/outputs";
import { Download } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { authorOutputBundleUrl } from "@/client/api/outputs-api";
import { useOutputSnapshots, usePublishOutput, useUpdateOutput } from "@/client/query/useOutputs";
import { notifyFailure } from "@/components/app/failure-toast";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { InlineEditInput } from "@/components/ui/inline-edit";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { OutputCommentsTab } from "./OutputCommentsTab";
import { OutputContentTab } from "./OutputContentTab";
import { OutputLinksTab } from "./OutputLinksTab";
import { OutputPublishTab } from "./OutputPublishTab";
import { outputAccessLabel, outputKindShortLabel, supportsComments } from "./output-labels";

export type OutputDetailTab = "content" | "publish" | "links" | "comments";

export function OutputDetailPane({
  projectId,
  output,
  canEdit,
  initialTab,
  onRevoked,
}: {
  projectId: string;
  output: OutputTargetSummary;
  canEdit: boolean;
  initialTab?: OutputDetailTab;
  onRevoked: () => void;
}) {
  const showCommentsTab = supportsComments(output.kind);
  const defaultTab: OutputDetailTab =
    initialTab ?? (canEdit ? "content" : showCommentsTab ? "comments" : "content");

  const [activeTab, setActiveTab] = useState<OutputDetailTab>(defaultTab);
  const [titleDraft, setTitleDraft] = useState(output.title);
  const [draftNodeIds, setDraftNodeIds] = useState<string[]>(output.includeNodeIds);

  const updateOutput = useUpdateOutput(projectId, output.id);
  const publishOutput = usePublishOutput(projectId, output.id);
  const {
    snapshots,
    isLoading: snapshotsLoading,
    isError: snapshotsError,
    refetch: refetchSnapshots,
  } = useOutputSnapshots(projectId, output.id);

  useEffect(() => {
    setTitleDraft(output.title);
    setDraftNodeIds(output.includeNodeIds);
  }, [output.id, output.title, output.includeNodeIds]);

  useEffect(() => {
    if (initialTab) setActiveTab(initialTab);
  }, [initialTab]);

  useEffect(() => {
    if (!showCommentsTab && activeTab === "comments") {
      setActiveTab("content");
    }
  }, [showCommentsTab, activeTab]);

  const selectionDirty = useMemo(() => {
    if (draftNodeIds.length !== output.includeNodeIds.length) return true;
    const saved = new Set(output.includeNodeIds);
    return draftNodeIds.some((id) => !saved.has(id));
  }, [draftNodeIds, output.includeNodeIds]);

  const publishedSnapshot =
    snapshots.find((snap) => snap.id === output.publishedSnapshotId) ?? null;

  const itemTitles = useMemo(() => {
    const map = new Map<string, string>();
    const ordered = [...snapshots].sort((a, b) => a.versionNumber - b.versionNumber);
    const walk = (nodes: readonly SnapshotNavNode[]) => {
      for (const node of nodes) {
        if ("children" in node) {
          walk(node.children);
        } else {
          map.set(node.itemKey, node.title);
        }
      }
    };
    for (const snap of ordered) {
      walk(snap.manifest.navTree);
    }
    return map;
  }, [snapshots]);

  const commitTitle = () => {
    if (!canEdit) return;
    const trimmed = titleDraft.trim();
    if (!trimmed) {
      setTitleDraft(output.title);
      return;
    }
    if (trimmed === output.title) return;
    void updateOutput.mutateAsync({ title: trimmed }).catch((error) => {
      setTitleDraft(output.title);
      notifyFailure({
        key: `output-rename:${output.id}`,
        title: t`Couldn't save`,
        detail: error,
      });
    });
  };

  const handleSaveSelection = async () => {
    try {
      await updateOutput.mutateAsync({ includeNodeIds: draftNodeIds });
      return true;
    } catch (error) {
      notifyFailure({
        key: `output-selection:${output.id}`,
        title: t`Couldn't save`,
        detail: error,
      });
      return false;
    }
  };

  const handlePublish = async () => {
    if (selectionDirty) {
      const saved = await handleSaveSelection();
      if (!saved) return;
    }
    try {
      await publishOutput.mutateAsync();
    } catch (error) {
      notifyFailure({
        key: `output-publish:${output.id}`,
        title: t`Couldn't publish`,
        detail: error,
      });
    }
  };

  const canPublish = draftNodeIds.length > 0;
  const publishDisabledReason = t`Select at least one file`;

  return (
    <div className="mx-auto flex w-full max-w-3xl flex-col gap-6 px-5 py-6 sm:px-8">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div className="flex min-w-0 flex-1 flex-col gap-2">
          {canEdit ? (
            <InlineEditInput
              value={titleDraft}
              onChange={(event) => setTitleDraft(event.target.value)}
              onBlur={commitTitle}
              onKeyDown={(event) => {
                if (event.key === "Enter") {
                  event.preventDefault();
                  event.currentTarget.blur();
                } else if (event.key === "Escape") {
                  setTitleDraft(output.title);
                  event.currentTarget.blur();
                }
              }}
              aria-label={t`Output title`}
              className="text-xl font-semibold tracking-tight text-foreground"
            />
          ) : (
            <h2 className="truncate text-xl font-semibold tracking-tight text-foreground">
              {output.title}
            </h2>
          )}
          <div className="flex flex-wrap items-center gap-1.5">
            <Chip kind="state" tone="neutral">
              {outputKindShortLabel(output.kind)}
            </Chip>
            <Chip kind="state" tone="neutral">
              {outputAccessLabel(output.access)}
            </Chip>
            {publishedSnapshot ? (
              <Chip kind="state" tone="jade">
                {`v${publishedSnapshot.versionNumber}`}
              </Chip>
            ) : (
              <Chip kind="state" tone="neutral" dashed>
                <Trans>Unpublished</Trans>
              </Chip>
            )}
          </div>
        </div>

        <div className="flex shrink-0 flex-wrap items-center gap-2">
          {output.kind === "video-export" && output.publishedSnapshotId !== null ? (
            <Button asChild size="sm" variant="outline">
              <a href={authorOutputBundleUrl(projectId, output.id)} download>
                <Download className="size-3.5" aria-hidden />
                <Trans>Download ZIP</Trans>
              </a>
            </Button>
          ) : null}
          {canEdit ? (
            <span title={!canPublish ? publishDisabledReason : undefined}>
              <Button
                type="button"
                size="sm"
                disabled={!canPublish || publishOutput.isPending || updateOutput.isPending}
                onClick={() => void handlePublish()}
              >
                {publishOutput.isPending ? (
                  <Trans>Publishing…</Trans>
                ) : (
                  <Trans>Publish snapshot</Trans>
                )}
              </Button>
            </span>
          ) : null}
        </div>
      </header>

      <Tabs value={activeTab} onValueChange={(v) => setActiveTab(v as OutputDetailTab)}>
        <TabsList>
          <TabsTrigger value="content">
            <Trans>Content</Trans>
          </TabsTrigger>
          {canEdit ? (
            <TabsTrigger value="publish">
              <Trans>Publish</Trans>
            </TabsTrigger>
          ) : null}
          {canEdit ? (
            <TabsTrigger value="links">
              <Trans>Links & access</Trans>
            </TabsTrigger>
          ) : null}
          {showCommentsTab ? (
            <TabsTrigger value="comments">
              <Trans>Comments</Trans>
            </TabsTrigger>
          ) : null}
        </TabsList>

        <TabsContent value="content">
          <OutputContentTab
            projectId={projectId}
            canEdit={canEdit}
            draftNodeIds={draftNodeIds}
            isDirty={selectionDirty}
            isSaving={updateOutput.isPending}
            onChangeNodeIds={setDraftNodeIds}
            onSave={() => void handleSaveSelection()}
          />
        </TabsContent>

        {canEdit ? (
          <TabsContent value="publish">
            <OutputPublishTab
              projectId={projectId}
              output={output}
              snapshots={snapshots}
              snapshotsLoading={snapshotsLoading}
              snapshotsError={snapshotsError}
              onRetrySnapshots={() => void refetchSnapshots()}
              canEdit={canEdit}
              canPublish={canPublish}
              publishDisabledReason={publishDisabledReason}
              isPublishing={publishOutput.isPending || updateOutput.isPending}
              onPublish={() => void handlePublish()}
              onRevoked={onRevoked}
            />
          </TabsContent>
        ) : null}

        {canEdit ? (
          <TabsContent value="links">
            <OutputLinksTab projectId={projectId} output={output} />
          </TabsContent>
        ) : null}

        {showCommentsTab ? (
          <TabsContent value="comments">
            <OutputCommentsTab projectId={projectId} output={output} itemTitles={itemTitles} />
          </TabsContent>
        ) : null}
      </Tabs>
    </div>
  );
}
