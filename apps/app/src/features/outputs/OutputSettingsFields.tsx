import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { OutputAccess, OutputConfig, OutputKind } from "@meridian/contracts/outputs";
import { useId } from "react";
import { Input } from "@/components/ui/input";
import { role } from "@/components/ui/roles";
import { SegmentedTabs } from "@/components/ui/segmented-tabs";
import { Switch } from "@/components/ui/switch";
import { Textarea } from "@/components/ui/textarea";
import { outputAccessLabel, supportsComments } from "./output-labels";

export function buildOutputConfig({
  kind,
  allowComments,
  description,
  entryPath,
}: {
  kind: OutputKind;
  allowComments: boolean;
  description: string;
  entryPath: string;
}): OutputConfig {
  const config: OutputConfig = {};
  if (supportsComments(kind)) config.allowComments = allowComments;
  if (description.trim()) config.description = description.trim();
  if (kind === "web-game" && entryPath.trim()) config.entryPath = entryPath.trim();
  return config;
}

export function OutputSettingsFields({
  kind,
  title,
  onTitleChange,
  access,
  onAccessChange,
  slug,
  onSlugChange,
  slugInvalid,
  allowComments,
  onAllowCommentsChange,
  entryPath,
  onEntryPathChange,
  description,
  onDescriptionChange,
  autoFocusTitle = false,
  titleRequired = false,
  titlePlaceholder,
  descriptionPlaceholder,
  framedCommentsSwitch = false,
}: {
  kind: OutputKind;
  title: string;
  onTitleChange: (value: string) => void;
  access: OutputAccess;
  onAccessChange: (value: OutputAccess) => void;
  slug: string;
  onSlugChange: (value: string) => void;
  slugInvalid: boolean;
  allowComments: boolean;
  onAllowCommentsChange: (value: boolean) => void;
  entryPath: string;
  onEntryPathChange: (value: string) => void;
  description: string;
  onDescriptionChange: (value: string) => void;
  autoFocusTitle?: boolean;
  titleRequired?: boolean;
  titlePlaceholder?: string;
  descriptionPlaceholder?: string;
  framedCommentsSwitch?: boolean;
}) {
  const titleId = useId();
  const slugId = useId();
  const entryPathId = useId();
  const descriptionId = useId();
  const normalizedSlug = slug.trim().toLowerCase();

  return (
    <>
      <div className="flex flex-col gap-1.5">
        <label htmlFor={titleId} className={role.subgroupLabel}>
          <Trans>Title</Trans>
        </label>
        <Input
          id={titleId}
          value={title}
          onChange={(event) => onTitleChange(event.target.value)}
          placeholder={titlePlaceholder}
          maxLength={200}
          autoFocus={autoFocusTitle}
          required={titleRequired}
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
          onChange={onAccessChange}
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
            onChange={(event) => onSlugChange(event.target.value)}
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
        <div
          className={
            framedCommentsSwitch
              ? "flex items-center justify-between gap-3 rounded-lg border border-border-subtle bg-paper px-3 py-2.5"
              : "flex items-center justify-between gap-3"
          }
        >
          <span className="text-sm text-foreground">
            <Trans>Allow reader comments</Trans>
          </span>
          <Switch
            checked={allowComments}
            onCheckedChange={onAllowCommentsChange}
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
            onChange={(event) => onEntryPathChange(event.target.value)}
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
          onChange={(event) => onDescriptionChange(event.target.value)}
          placeholder={descriptionPlaceholder}
          rows={2}
          maxLength={4000}
        />
      </div>
    </>
  );
}
