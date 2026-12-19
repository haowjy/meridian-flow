import { t } from "@lingui/core/macro";
import type { LucideIcon } from "lucide-react";
import { ListRowField } from "@/components/ui/list-row";
import { EntryNameField } from "./EntryNameField";
import { useRenameEntryForm } from "./use-rename-entry-form";

export function EntryRenameRow({
  options,
  icon,
  depth,
}: {
  options: Parameters<typeof useRenameEntryForm>[0];
  icon: LucideIcon;
  depth?: number;
}) {
  const form = useRenameEntryForm(options);
  return (
    <ListRowField depth={depth} icon={icon}>
      <EntryNameField form={form} label={t`Rename`} />
    </ListRowField>
  );
}
