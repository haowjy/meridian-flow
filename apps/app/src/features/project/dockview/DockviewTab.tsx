import { t } from "@lingui/core/macro";
import type { IDockviewPanelHeaderProps } from "dockview-react";
import { FileText, FolderOpen, MessageSquare, StickyNote, X } from "lucide-react";
import { useEffect, useState } from "react";
import { cn } from "@/lib/utils";

function PanelKindIcon({ component }: { component: string }) {
  switch (component) {
    case "note":
      return <StickyNote className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "chat":
      return <MessageSquare className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    case "picker":
      return <FolderOpen className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
    default:
      return <FileText className="size-3.5 shrink-0 text-muted-foreground" aria-hidden />;
  }
}

export function DockviewTab({ api }: IDockviewPanelHeaderProps) {
  const [title, setTitle] = useState(() => api.title ?? "");
  const [isActive, setIsActive] = useState(() => api.isActive);

  useEffect(() => {
    setTitle(api.title ?? "");
    setIsActive(api.isActive);
    const d1 = api.onDidTitleChange((event) => setTitle(event.title));
    const d2 = api.onDidActiveChange((event) => setIsActive(event.isActive));
    return () => {
      d1.dispose();
      d2.dispose();
    };
  }, [api]);

  const component = api.id.startsWith("note:")
    ? "note"
    : api.id === "chat"
      ? "chat"
      : api.id.startsWith("picker:")
        ? "picker"
        : "chapter";

  return (
    <div
      data-dockview-tab={api.id}
      data-dockview-tab-kind={component}
      onAuxClick={(event) => {
        if (event.button === 1) {
          event.preventDefault();
          api.close();
        }
      }}
      className={cn(
        "group flex h-full max-w-52 min-w-20 items-center gap-1.5 px-2.5 select-none",
        isActive ? "text-foreground" : "text-muted-foreground",
      )}
    >
      <PanelKindIcon component={component} />
      <span className="min-w-0 flex-1 truncate text-xs leading-none font-medium">
        {title || t`Untitled`}
      </span>
      <button
        type="button"
        aria-label={t`Close ${title || t`pane`}`}
        onPointerDown={(event) => event.stopPropagation()}
        onClick={(event) => {
          event.stopPropagation();
          api.close();
        }}
        className={cn(
          "flex size-4 shrink-0 cursor-pointer items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-ink-fill-strong hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus",
          !isActive && "opacity-0 group-hover:opacity-100 focus-visible:opacity-100",
        )}
      >
        <X className="size-3" aria-hidden />
      </button>
    </div>
  );
}
