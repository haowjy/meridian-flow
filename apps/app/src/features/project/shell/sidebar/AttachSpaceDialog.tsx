import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { SpaceMountMode, SpaceMountSummary } from "@meridian/contracts/protocol";
import { BookOpen, Check, Lock, Pencil } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { useProjectListStatus } from "@/client/query/useProjectList";
import { useAttachSpaceMount } from "@/client/query/useSpaceMounts";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { ListLine, ListRow } from "@/components/ui/list-row";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { cn } from "@/lib/utils";

export function AttachSpaceDialog({
  projectId,
  attached,
  open,
  onOpenChange,
}: {
  projectId: string;
  attached: readonly SpaceMountSummary[];
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const { projects, isFetching, isError } = useProjectListStatus();
  const isLoading = projects === null && isFetching;
  const attach = useAttachSpaceMount(projectId);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [alias, setAlias] = useState("");
  const [mode, setMode] = useState<SpaceMountMode>("read");
  const [failed, setFailed] = useState(false);

  const attachedIds = useMemo(
    () => new Set(attached.map((mount) => mount.targetSpaceId)),
    [attached],
  );
  const candidates = useMemo(
    () =>
      (projects ?? []).filter(
        (space) => !space.isPersonal && space.id !== projectId && !attachedIds.has(space.id),
      ),
    [projects, projectId, attachedIds],
  );
  const selected = candidates.find((space) => space.id === selectedId) ?? null;

  useEffect(() => {
    if (!open) return;
    setSelectedId(null);
    setAlias("");
    setMode("read");
    setFailed(false);
  }, [open]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!selected || attach.isPending) return;
    setFailed(false);
    try {
      const trimmedAlias = alias.trim();
      await attach.mutateAsync({
        targetSpaceId: selected.id,
        ...(trimmedAlias ? { alias: trimmedAlias } : {}),
        mode,
      });
      onOpenChange(false);
    } catch (error) {
      reportError(error);
      setFailed(true);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <Trans>Attach space</Trans>
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <div className="space-y-1.5">
            <span className="block font-medium text-foreground text-sm">
              <Trans>Space</Trans>
            </span>
            <div className="max-h-48 overflow-y-auto rounded-lg border border-border-subtle p-1">
              {isError ? (
                <InlineErrorRow message={t`Couldn't load spaces.`} />
              ) : isLoading ? (
                <ListLine iconSlot status>
                  <Trans>Loading spaces…</Trans>
                </ListLine>
              ) : candidates.length === 0 ? (
                <ListLine iconSlot>
                  <Trans>No other spaces available.</Trans>
                </ListLine>
              ) : (
                candidates.map((space) => {
                  const chosen = space.id === selectedId;
                  return (
                    <ListRow
                      key={space.id}
                      density="menu"
                      icon={BookOpen}
                      title={space.title}
                      current={chosen}
                      trailing={
                        <Check
                          className={cn("size-3.5 text-primary", !chosen && "opacity-0")}
                          aria-hidden
                        />
                      }
                      onOpen={() => setSelectedId(space.id)}
                    />
                  );
                })
              )}
            </div>
          </div>

          <div className="space-y-1.5">
            <label
              htmlFor="attach-space-alias"
              className="block font-medium text-foreground text-sm"
            >
              <Trans>Alias (optional)</Trans>
            </label>
            <Input
              id="attach-space-alias"
              value={alias}
              onChange={(event) => setAlias(event.target.value)}
              placeholder={selected?.title ?? t`Space name`}
              disabled={attach.isPending}
            />
          </div>

          <div className="space-y-1.5">
            <span className="block font-medium text-foreground text-sm">
              <Trans>Access</Trans>
            </span>
            <SegmentedTabs
              label={t`Attached space access`}
              value={mode}
              onChange={setMode}
              fill
              options={[
                { value: "read", label: t`Read-only`, icon: Lock },
                { value: "edit", label: t`Editable`, icon: Pencil },
              ]}
            />
          </div>

          {failed ? <InlineErrorRow message={t`Couldn't attach space.`} /> : null}

          <DialogFooter>
            <Button
              type="button"
              variant="ghost"
              onClick={() => onOpenChange(false)}
              disabled={attach.isPending}
            >
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!selected || attach.isPending}>
              {attach.isPending ? <Trans>Attaching…</Trans> : <Trans>Attach space</Trans>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
