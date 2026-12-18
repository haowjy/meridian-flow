import { t } from "@lingui/core/macro";
import type { ProjectTemplate } from "@meridian/contracts/projects";
import { useRouter } from "@tanstack/react-router";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { useEffect, useId, useState } from "react";
import { useCreateProject } from "@/client/query/useProjectCreation";
import { notifyFailure } from "@/components/app/failure-toast";
import { CreationDialog } from "@/features/creation/CreationDialog";
import { preloadProjectWorkspace } from "@/features/project/preload-project-workspace";
import { cn } from "@/lib/utils";
import { ProjectLibrary } from "./ProjectLibrary";
import { SpaceCover } from "./SpaceCover";

// Any fixed id gives the preview one steady tint; the real cover is keyed to the new Space's id.
const PREVIEW_COVER_ID = "new-space";

function starters(): { template: ProjectTemplate; title: string; holds: string }[] {
  return [
    {
      template: "book",
      title: t`A book`,
      holds: t`manuscript folder with a first chapter, and kb`,
    },
    {
      template: "world",
      title: t`A world`,
      holds: t`characters, places, factions, timeline, rules`,
    },
    { template: "blank", title: t`Nothing`, holds: t`an empty Space` },
  ];
}

export function NewProjectView({ initialName }: { initialName?: string }) {
  const { create } = useCreateProject();
  const router = useRouter();
  const { user } = useAuth();
  const byline = [user?.firstName, user?.lastName].filter(Boolean).join(" ").trim() || null;
  const [template, setTemplate] = useState<ProjectTemplate>("book");
  const startId = useId();
  useEffect(() => {
    preloadProjectWorkspace();
  }, []);
  return (
    <>
      <ProjectLibrary />
      <CreationDialog
        title={t`New space`}
        nameLabel={t`Title`}
        initialName={initialName}
        namePlaceholder={t`Untitled`}
        submitLabel={t`Create space`}
        preview={(name) => (
          <SpaceCover id={PREVIEW_COVER_ID} title={name.trim() || t`Untitled`} byline={byline} />
        )}
        onClose={() => void router.navigate({ to: "/", replace: true })}
        onCreate={({ name }) =>
          create({ title: name, template }).catch(() =>
            notifyFailure({ key: "project-create", title: t`Couldn't create` }),
          )
        }
      >
        <fieldset className="m-0 grid gap-1.5 border-0 p-0">
          <legend id={startId} className="mb-2 text-base font-medium md:text-sm">
            {t`Start with`}
          </legend>
          {starters().map((starter) => (
            <label
              key={starter.template}
              className={cn(
                "flex cursor-pointer items-start gap-2.5 rounded-lg border px-3 py-2 has-focus-visible:ring-2 has-focus-visible:ring-ring",
                template === starter.template
                  ? "border-primary bg-primary-tint"
                  : "border-border-subtle hover:bg-ink-fill",
              )}
            >
              <input
                type="radio"
                name={startId}
                value={starter.template}
                checked={template === starter.template}
                onChange={() => setTemplate(starter.template)}
                className="mt-1 accent-primary"
              />
              <span className="min-w-0">
                <span className="block text-sm font-medium">{starter.title}</span>
                <span className="block text-xs text-muted-foreground">{starter.holds}</span>
              </span>
            </label>
          ))}
        </fieldset>
      </CreationDialog>
    </>
  );
}
