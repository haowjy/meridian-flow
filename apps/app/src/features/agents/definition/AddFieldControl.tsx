import { Trans } from "@lingui/react/macro";
import type { LucideIcon } from "lucide-react";
import type { ReactNode } from "react";
import { AddPropertyMenu, type AddPropertyOption } from "@/components/properties/AddPropertyMenu";

export interface AddFieldOption {
  id: string;
  label: ReactNode;
  icon?: LucideIcon;
  searchText?: string;
  summary?: string;
  onSelect: () => void;
}

export function AddFieldControl({
  primaryOptions,
  ignoredOptions,
  editable,
  held,
  canAddCustomKey,
  onAddCustomKey,
}: {
  primaryOptions: readonly AddFieldOption[];
  ignoredOptions: readonly AddFieldOption[];
  editable: boolean;
  held: boolean;
  canAddCustomKey: (key: string) => boolean;
  onAddCustomKey: (key: string) => boolean;
}) {
  const primary: AddPropertyOption[] = primaryOptions.map((item) => ({
    ...item,
    onSelect: () => item.onSelect(),
  }));
  const secondary: AddPropertyOption[] = ignoredOptions.map((item) => ({
    ...item,
    dimmed: true,
    onSelect: () => item.onSelect(),
  }));

  return (
    <AddPropertyMenu
      primaryOptions={primary}
      secondarySectionLabel={
        <Trans>Flow ignores this. Other apps that read this file may use it.</Trans>
      }
      secondaryOptions={secondary}
      editable={editable}
      held={held}
      dataDefinitionAddField
      canAddCustomKey={canAddCustomKey}
      onAddCustomKey={onAddCustomKey}
    />
  );
}
