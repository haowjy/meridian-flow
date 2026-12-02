import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Lock, Pencil } from "lucide-react";
import { useEffect, useState } from "react";
import type { SpaceMountMode } from "@/client/api/space-mounts-api";
import { useExtractToSpace } from "@/client/query/useSpaceMounts";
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
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import type { TreeDirectory } from "@/core/project-tree/tree-view";

export function ExtractToSpaceDialog({
  projectId,
  folder,
  onClose,
}: {
  projectId: string;
  folder: TreeDirectory | null;
  onClose: () => void;
}) {
  const extract = useExtractToSpace(projectId);
  const [title, setTitle] = useState("");
  const [mode, setMode] = useState<SpaceMountMode>("edit");
  const [failed, setFailed] = useState(false);

  useEffect(() => {
    if (!folder) return;
    setTitle(folder.name);
    setMode("edit");
    setFailed(false);
  }, [folder]);

  const submit = async (event: React.FormEvent) => {
    event.preventDefault();
    const trimmed = title.trim();
    if (!folder || !trimmed || extract.isPending) return;
    setFailed(false);
    try {
      await extract.mutateAsync({
        folderPath: folder.path.replace(/^\/+/, ""),
        title: trimmed,
        mode,
      });
      onClose();
    } catch (error) {
      reportError(error);
      setFailed(true);
    }
  };

  return (
    <Dialog open={folder !== null} onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-md">
        <DialogHeader>
          <DialogTitle>
            <Trans>Extract to space</Trans>
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={(event) => void submit(event)} className="space-y-4">
          <div className="space-y-1.5">
            <label
              htmlFor="extract-space-title"
              className="block font-medium text-foreground text-sm"
            >
              <Trans>New space title</Trans>
            </label>
            <Input
              id="extract-space-title"
              value={title}
              onChange={(event) => setTitle(event.target.value)}
              placeholder={folder?.name ?? t`Space title`}
              disabled={extract.isPending}
              autoFocus
            />
          </div>

          <div className="space-y-1.5">
            <span className="block font-medium text-foreground text-sm">
              <Trans>Access here</Trans>
            </span>
            <SegmentedTabs
              label={t`Extracted space access`}
              value={mode}
              onChange={setMode}
              fill
              options={[
                { value: "edit", label: t`Editable`, icon: Pencil },
                { value: "read", label: t`Read-only`, icon: Lock },
              ]}
            />
          </div>

          {failed ? <InlineErrorRow message={t`Couldn't extract folder.`} /> : null}

          <DialogFooter>
            <Button type="button" variant="ghost" onClick={onClose} disabled={extract.isPending}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={!title.trim() || extract.isPending}>
              {extract.isPending ? <Trans>Extracting…</Trans> : <Trans>Extract</Trans>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
