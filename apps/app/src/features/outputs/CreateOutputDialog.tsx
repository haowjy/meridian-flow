import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { OutputAccess, OutputKind, OutputTargetSummary } from "@meridian/contracts/outputs";
import { useId, useState } from "react";
import { useCreateOutput } from "@/client/query/useOutputs";
import { notifyFailure } from "@/components/app/failure-toast";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { role } from "@/components/ui/roles";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { cn } from "@/lib/utils";
import {
  defaultAccessForKind,
  OUTPUT_KINDS,
  OUTPUT_SLUG_PATTERN,
  outputAccessLabel,
  outputKindDescription,
  outputKindLabel,
  slugifyTitle,
  supportsComments,
} from "./output-labels";

export function CreateOutputDialog({
  projectId,
  onClose,
  onCreated,
}: {
  projectId: string;
  onClose: () => void;
  onCreated: (output: OutputTargetSummary) => void;
}) {
  const createOutput = useCreateOutput(projectId);
  const titleId = useId();
  const slugId = useId();
  const entryPathId = useId();
  const descriptionId = useId();
  const [kind, setKind] = useState<OutputKind>("review");
  const [title, setTitle] = useState("");
  const [access, setAccess] = useState<OutputAccess>(() => defaultAccessForKind("review"));
  const [accessTouched, setAccessTouched] = useState(false);
  const [slug, setSlug] = useState("");
  const [slugTouched, setSlugTouched] = useState(false);
  const [allowComments, setAllowComments] = useState(true);
  const [description, setDescription] = useState("");
  const [entryPath, setEntryPath] = useState("");
  const [errorMessage, setErrorMessage] = useState<string | null>(null);

  const handleKindChange = (nextKind: OutputKind) => {
    setKind(nextKind);
    if (!accessTouched) {
      setAccess(defaultAccessForKind(nextKind));
    }
    if (nextKind === "review") {
      setAllowComments(true);
    }
  };

  const handleTitleChange = (nextTitle: string) => {
    setTitle(nextTitle);
    if (!slugTouched) {
      setSlug(slugifyTitle(nextTitle));
    }
  };

  const trimmedTitle = title.trim();
  const normalizedSlug = slug.trim().toLowerCase();
  const slugInvalid = access === "public" && !OUTPUT_SLUG_PATTERN.test(normalizedSlug);

  const handleSubmit = (event: React.FormEvent) => {
    event.preventDefault();
    if (!trimmedTitle) {
      setErrorMessage(t`Enter a title.`);
      return;
    }
    if (slugInvalid) {
      setErrorMessage(t`Use lowercase letters, numbers, and hyphens for the address.`);
      return;
    }
    setErrorMessage(null);
    const config: {
      allowComments?: boolean;
      description?: string;
      entryPath?: string;
    } = {};
    if (supportsComments(kind)) {
      config.allowComments = allowComments;
    }
    if (description.trim()) {
      config.description = description.trim();
    }
    if (kind === "web-game" && entryPath.trim()) {
      config.entryPath = entryPath.trim();
    }

    void createOutput
      .mutateAsync({
        kind,
        access,
        title: trimmedTitle,
        slug: access === "public" ? normalizedSlug : null,
        includeNodeIds: [],
        config: Object.keys(config).length > 0 ? config : undefined,
      })
      .then(
        (created) => {
          onCreated(created);
        },
        (error) => {
          notifyFailure({
            key: `output-create:${projectId}`,
            title: t`Couldn't create output`,
            detail: error,
          });
          setErrorMessage(t`Couldn't create output.`);
        },
      );
  };

  return (
    <Dialog open onOpenChange={(open) => !open && onClose()}>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>
            <Trans>New output</Trans>
          </DialogTitle>
        </DialogHeader>
        <form onSubmit={handleSubmit} className="flex min-h-0 flex-1 flex-col">
          <DialogBody className="flex flex-col gap-5 py-2">
            <fieldset className="flex flex-col gap-2">
              <legend className={cn(role.groupLabel, "mb-1")}>
                <Trans>Kind</Trans>
              </legend>
              <div className="grid grid-cols-1 gap-2 sm:grid-cols-2">
                {OUTPUT_KINDS.map((option) => {
                  const selected = kind === option;
                  return (
                    <button
                      key={option}
                      type="button"
                      aria-pressed={selected}
                      onClick={() => handleKindChange(option)}
                      className={cn(
                        "focus-ring flex flex-col gap-0.5 rounded-lg border p-2.5 text-left transition-colors",
                        selected
                          ? "border-foreground/40 bg-ink-fill-strong text-foreground"
                          : "border-border-subtle bg-paper hover:bg-ink-fill",
                      )}
                    >
                      <span className="text-sm font-medium text-foreground">
                        {outputKindLabel(option)}
                      </span>
                      <span className="text-xs text-muted-foreground">
                        {outputKindDescription(option)}
                      </span>
                    </button>
                  );
                })}
              </div>
            </fieldset>

            <div className="flex flex-col gap-1.5">
              <label htmlFor={titleId} className={role.subgroupLabel}>
                <Trans>Title</Trans>
              </label>
              <Input
                id={titleId}
                value={title}
                onChange={(event) => handleTitleChange(event.target.value)}
                placeholder={t`Beta Readers (Ch 1-5)`}
                maxLength={200}
                autoFocus
                required
              />
            </div>

            <div className="flex flex-col gap-1.5">
              <span className={role.subgroupLabel}>
                <Trans>Access</Trans>
              </span>
              <SegmentedTabs
                label={t`Access`}
                value={access}
                fill
                onChange={(next) => {
                  setAccess(next);
                  setAccessTouched(true);
                }}
                options={[
                  { value: "public", label: outputAccessLabel("public") },
                  { value: "unlisted", label: outputAccessLabel("unlisted") },
                  { value: "invite-only", label: outputAccessLabel("invite-only") },
                ]}
              />
            </div>

            {access === "public" ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={slugId} className={role.subgroupLabel}>
                  <Trans>Public address</Trans>
                </label>
                <Input
                  id={slugId}
                  value={slug}
                  onChange={(event) => {
                    setSlug(event.target.value);
                    setSlugTouched(true);
                  }}
                  placeholder={t`my-story`}
                  maxLength={100}
                  aria-invalid={slug.length > 0 && slugInvalid}
                />
                <span className="text-xs text-muted-foreground">
                  {normalizedSlug ? `/o/${normalizedSlug}` : "/o/my-story"}
                </span>
              </div>
            ) : null}

            {supportsComments(kind) ? (
              <div className="flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-paper px-3 py-2.5">
                <span className="text-sm text-foreground">
                  <Trans>Allow reader comments</Trans>
                </span>
                <Switch
                  checked={allowComments}
                  onCheckedChange={setAllowComments}
                  aria-label={t`Allow reader comments`}
                />
              </div>
            ) : null}

            {kind === "web-game" ? (
              <div className="flex flex-col gap-1.5">
                <label htmlFor={entryPathId} className={role.subgroupLabel}>
                  <Trans>Entry file path</Trans>
                </label>
                <Input
                  id={entryPathId}
                  value={entryPath}
                  onChange={(event) => setEntryPath(event.target.value)}
                  placeholder="app/index.html"
                  maxLength={1024}
                />
              </div>
            ) : null}

            <div className="flex flex-col gap-1.5">
              <label htmlFor={descriptionId} className={role.subgroupLabel}>
                <Trans>Description</Trans>
              </label>
              <Textarea
                id={descriptionId}
                value={description}
                onChange={(event) => setDescription(event.target.value)}
                placeholder={t`Optional summary for readers`}
                rows={2}
                maxLength={4000}
              />
            </div>

            {errorMessage ? <InlineErrorRow message={errorMessage} /> : null}
          </DialogBody>
          <DialogFooter>
            <Button type="button" variant="quiet" onClick={onClose}>
              <Trans>Cancel</Trans>
            </Button>
            <Button type="submit" disabled={createOutput.isPending}>
              {createOutput.isPending ? <Trans>Creating…</Trans> : <Trans>Create output</Trans>}
            </Button>
          </DialogFooter>
        </form>
      </DialogContent>
    </Dialog>
  );
}
