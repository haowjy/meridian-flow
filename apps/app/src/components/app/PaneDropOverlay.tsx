import { UploadCloud } from "lucide-react";
import type { ReactNode } from "react";

import "./pane-drop-overlay.css";

export function PaneDropOverlay({
  label,
  icon,
  overlayKind,
}: {
  label: ReactNode;
  icon?: ReactNode;
  overlayKind?: string;
}) {
  return (
    <div
      className="meridian-pane-drop-overlay"
      aria-hidden="true"
      data-pane-drop-overlay={overlayKind}
    >
      {icon ?? <UploadCloud className="size-8" />}
      <span>{label}</span>
    </div>
  );
}
