import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { OutputAccess, OutputKind, OutputTargetSummary } from "@meridian/contracts/outputs";
import { useState } from "react";
import { httpErrorStatus } from "@/client/api/http-client";
import { useCreateOutput } from "@/client/query/useOutputs";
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
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";
import { buildOutputConfig, OutputSettingsFields } from "./OutputSettingsFields";
import {
  defaultAccessForKind,
  OUTPUT_KINDS,
  OUTPUT_SLUG_PATTERN,
  outputKindDescription,
  outputKindLabel,
  slugifyTitle,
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
    const config = buildOutputConfig({ kind, allowComments, description, entryPath });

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
          if (httpErrorStatus(error) === 409) {
            setErrorMessage(t`That public address is already in use.`);
          } else {
            setErrorMessage(t`Couldn't create output.`);
          }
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

            <OutputSettingsFields
              kind={kind}
              title={title}
              onTitleChange={handleTitleChange}
              access={access}
              onAccessChange={(next) => {
                setAccess(next);
                setAccessTouched(true);
              }}
              slug={slug}
              onSlugChange={(next) => {
                setSlug(next);
                setSlugTouched(true);
              }}
              slugInvalid={slugInvalid}
              allowComments={allowComments}
              onAllowCommentsChange={setAllowComments}
              entryPath={entryPath}
              onEntryPathChange={setEntryPath}
              description={description}
              onDescriptionChange={setDescription}
              autoFocusTitle
              titleRequired
              titlePlaceholder={t`Beta Readers (Ch 1-5)`}
              descriptionPlaceholder={t`Optional summary for readers`}
              framedCommentsSwitch
            />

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
