import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { ArrowLeft, Globe, MoreHorizontal, Pencil, Settings, Upload, Users } from "lucide-react";
import { useState } from "react";
import { useAccountEpochSignal } from "@/client/account/account-context";
import { useSpaceRole } from "@/client/query/useSpaceSharing";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
  useMenuActionDispatch,
} from "@/components/ui/dropdown-menu";
import { IconButton } from "@/components/ui/icon-button";
import { useSettingsNavigation } from "@/features/account/SettingsDialog";
import { ExportProjectDialog } from "@/features/export/ExportProjectDialog";
import { ShareSpaceDialog } from "../sharing/ShareSpaceDialog";

export function ProjectMenu({
  projectId,
  project,
  onRename,
}: {
  projectId: string;
  project: string;
  onRename(): void;
}) {
  const accountSignal = useAccountEpochSignal();
  const settings = useSettingsNavigation();
  const { canEditSpace, canCommentSpace } = useSpaceRole(projectId);
  const [sharing, setSharing] = useState(false);
  const [exporting, setExporting] = useState(false);
  const { dispatch, onCloseAutoFocus } = useMenuActionDispatch();
  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <IconButton size="xs" label={t`Space actions`}>
            <MoreHorizontal aria-hidden />
          </IconButton>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" onCloseAutoFocus={onCloseAutoFocus}>
          {canEditSpace ? (
            <DropdownMenuItem onSelect={() => dispatch(onRename)}>
              <Pencil aria-hidden className="size-3.5" />
              <Trans>Rename space</Trans>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={() => dispatch(() => setSharing(true))}>
            <Users aria-hidden className="size-3.5" />
            <Trans>Share & members…</Trans>
          </DropdownMenuItem>
          {canCommentSpace ? (
            <DropdownMenuItem asChild>
              <Link to="/spaces/$projectId/outputs" params={{ projectId }}>
                <Globe aria-hidden className="size-3.5" />
                <Trans>Outputs</Trans>
              </Link>
            </DropdownMenuItem>
          ) : null}
          <DropdownMenuItem onSelect={() => dispatch(() => setExporting(true))}>
            <Upload aria-hidden className="size-3.5" />
            <Trans>Export space…</Trans>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem onSelect={() => dispatch(() => settings.open())} note="Ctrl ,">
            <Settings aria-hidden className="size-3.5" />
            <Trans>Settings</Trans>
          </DropdownMenuItem>
          <DropdownMenuItem asChild>
            <Link to="/">
              <ArrowLeft aria-hidden className="size-3.5" />
              <Trans>All spaces</Trans>
            </Link>
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      {sharing ? (
        <ShareSpaceDialog
          key={projectId}
          projectId={projectId}
          project={project}
          onClose={() => setSharing(false)}
        />
      ) : null}
      {exporting ? (
        <ExportProjectDialog
          key={projectId}
          accountSignal={accountSignal}
          projectId={projectId}
          project={project}
          onClose={() => setExporting(false)}
        />
      ) : null}
    </>
  );
}
