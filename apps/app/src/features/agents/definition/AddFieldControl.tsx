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
  editable,
  held,
  canAddCustomKey,
  onAddCustomKey,
}: {
  primaryOptions: readonly AddFieldOption[];
  editable: boolean;
  held: boolean;
  canAddCustomKey: (key: string) => boolean;
  onAddCustomKey: (key: string) => boolean;
}) {
  const primary: AddPropertyOption[] = primaryOptions.map((item) => ({
    ...item,
    onSelect: () => item.onSelect(),
  }));

  return (
    <AddPropertyMenu
      primaryOptions={primary}
      editable={editable}
      held={held}
      dataDefinitionAddField
      canAddCustomKey={canAddCustomKey}
      onAddCustomKey={onAddCustomKey}
    />
  );
}
