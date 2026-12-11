import { t } from "@lingui/core/macro";
import type { IDockviewHeaderActionsProps } from "dockview-react";
import { Columns2, ExternalLink, Maximize2, Minimize2, Rows2, X } from "lucide-react";
import { useEffect, useState } from "react";
import { IconButton } from "@/components/ui/icon-button";

export function DockviewGroupActions({
  containerApi,
  group,
  activePanel,
}: IDockviewHeaderActionsProps) {
  const [isMaximized, setIsMaximized] = useState(() => group.api.isMaximized());
  const [locationType, setLocationType] = useState(() => group.api.location.type);

  useEffect(() => {
    const d1 = containerApi.onDidMaximizedGroupChange(() => {
      setIsMaximized(group.api.isMaximized());
    });
    const d2 = group.api.onDidLocationChange((event) => {
      setLocationType(event.location.type);
    });
    return () => {
      d1.dispose();
      d2.dispose();
    };
  }, [containerApi, group]);

  const split = (direction: "right" | "below") => {
    if (group.panels.length > 1 && activePanel) {
      activePanel.api.moveTo({
        group,
        position: direction === "right" ? "right" : "bottom",
      });
      return;
    }
    containerApi.addPanel({
      id: `picker:${crypto.randomUUID()}`,
      component: "picker",
      title: t`Open`,
      position: { referenceGroup: group, direction },
    });
  };

  const toggleMaximize = () => {
    if (group.api.isMaximized()) {
      group.api.exitMaximized();
    } else {
      group.api.maximize();
    }
  };

  const popout = () => {
    void containerApi.addPopoutGroup(group, {
      position: {
        width: 520,
        height: 640,
        left: Math.round(window.screenX + 120),
        top: Math.round(window.screenY + 80),
      },
    });
  };

  const isPopout = locationType === "popout";
  const isFloating = locationType === "floating";

  return (
    <div className="flex items-center gap-0.5 pr-1">
      {!isFloating && !isPopout ? (
        <>
          <IconButton
            size="xs"
            label={t`Split right`}
            data-dockview-action="split-right"
            onClick={() => split("right")}
          >
            <Columns2 className="size-3.5" aria-hidden />
          </IconButton>
          <IconButton
            size="xs"
            label={t`Split down`}
            data-dockview-action="split-down"
            onClick={() => split("below")}
          >
            <Rows2 className="size-3.5" aria-hidden />
          </IconButton>
          <IconButton
            size="xs"
            label={isMaximized ? t`Restore pane` : t`Maximize pane`}
            data-dockview-action="zoom"
            onClick={toggleMaximize}
          >
            {isMaximized ? (
              <Minimize2 className="size-3.5" aria-hidden />
            ) : (
              <Maximize2 className="size-3.5" aria-hidden />
            )}
          </IconButton>
        </>
      ) : null}
      {!isPopout ? (
        <IconButton
          size="xs"
          label={t`Pop out to window`}
          data-dockview-action="popout"
          onClick={popout}
        >
          <ExternalLink className="size-3.5" aria-hidden />
        </IconButton>
      ) : null}
      <IconButton
        size="xs"
        label={t`Close pane`}
        data-dockview-action="close-group"
        onClick={() => group.api.close()}
      >
        <X className="size-3.5" aria-hidden />
      </IconButton>
    </div>
  );
}
