import { t } from "@lingui/core/macro";
import { PROJECT_TEMPLATES, type ProjectTemplate } from "@meridian/contracts/projects";
import { useRouter } from "@tanstack/react-router";
import {
  BookOpen,
  Drama,
  Film,
  Folder,
  Gamepad2,
  Globe,
  type LucideIcon,
  PenLine,
} from "lucide-react";
import { useEffect, useId, useState } from "react";
import { useCreateProject } from "@/client/query/useProjectCreation";
import { notifyFailure } from "@/components/app/failure-toast";
import { CreationDialog } from "@/features/creation/CreationDialog";
import { preloadProjectWorkspace } from "@/features/project/preload-project-workspace";
import { cn } from "@/lib/utils";
import { ProjectLibrary } from "./ProjectLibrary";

type TemplateOption = {
  id: ProjectTemplate;
  icon: LucideIcon;
  label: () => string;
};

const TEMPLATE_OPTIONS: readonly TemplateOption[] = [
  { id: "book", icon: BookOpen, label: () => t`Book` },
  { id: "blank", icon: Folder, label: () => t`Blank` },
  { id: "world", icon: Globe, label: () => t`World` },
  { id: "blog", icon: PenLine, label: () => t`Blog` },
  { id: "web-game", icon: Gamepad2, label: () => t`Web Game` },
  { id: "roleplay", icon: Drama, label: () => t`Roleplay` },
  { id: "video-series", icon: Film, label: () => t`Video Series` },
];

export function NewProjectView({ initialName }: { initialName?: string }) {
  const { create } = useCreateProject();
  const router = useRouter();
  const [template, setTemplate] = useState<ProjectTemplate>("book");
  const radioName = useId();
  useEffect(() => {
    preloadProjectWorkspace();
  }, []);
  return (
    <>
      <ProjectLibrary />
      <CreationDialog
        title={t`Create a space`}
        nameLabel={t`Space title`}
        initialName={initialName}
        namePlaceholder={t`Name your space`}
        submitLabel={t`Create space`}
        onClose={() => void router.navigate({ to: "/", replace: true })}
        onCreate={({ name }) =>
          create({ title: name, template }).catch(() =>
            notifyFailure({ key: "project-create", title: t`Couldn't create` }),
          )
        }
      >
        <fieldset className="grid shrink-0 gap-2 border-0 p-0">
          <legend className="mb-2 text-base font-medium md:text-sm">{t`Starter template`}</legend>
          <div className="grid grid-cols-2 gap-2 sm:grid-cols-3">
            {TEMPLATE_OPTIONS.map(({ id, icon: Icon, label }) => {
              const selected = template === id;
              const folders = PROJECT_TEMPLATES[id];
              return (
                <label
                  key={id}
                  className={cn(
                    "has-[:focus-visible]:focus-ring flex cursor-pointer flex-col items-start gap-1 rounded-lg border p-2.5 text-left transition-colors",
                    selected
                      ? "border-primary bg-accent/50 text-foreground"
                      : "border-border bg-card text-foreground hover:bg-ink-fill",
                  )}
                >
                  <input
                    type="radio"
                    name={radioName}
                    value={id}
                    checked={selected}
                    onChange={() => setTemplate(id)}
                    className="sr-only"
                  />
                  <span className="flex items-center gap-1.5 text-sm font-medium">
                    <Icon className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />
                    {label()}
                  </span>
                  <span className="line-clamp-2 text-xs text-muted-foreground">
                    {folders.length > 0 ? folders.join(", ") : t`Empty`}
                  </span>
                </label>
              );
            })}
          </div>
        </fieldset>
      </CreationDialog>
    </>
  );
}
