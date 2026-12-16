import {
  AlignLeft,
  Braces,
  Calendar,
  CalendarClock,
  CheckSquare,
  CornerUpRight,
  Hash,
  List,
  type LucideIcon,
  Tags,
} from "lucide-react";
import type { PropertyKind } from "@/core/properties/property-kind";
import { cn } from "@/lib/utils";

export const PROPERTY_KIND_ICONS: Record<PropertyKind, LucideIcon> = {
  text: AlignLeft,
  list: List,
  number: Hash,
  boolean: CheckSquare,
  date: Calendar,
  datetime: CalendarClock,
  complex: Braces,
};

const KEY_ICONS: Partial<Record<string, LucideIcon>> = {
  aliases: CornerUpRight,
  tags: Tags,
};

export function propertyIcon(kind: PropertyKind, fieldKey?: string): LucideIcon {
  const keyIcon = fieldKey !== undefined && kind === "list" ? KEY_ICONS[fieldKey] : undefined;
  return keyIcon ?? PROPERTY_KIND_ICONS[kind];
}

export function PropertyKindIcon({
  kind,
  fieldKey,
  className,
}: {
  kind: PropertyKind;
  fieldKey?: string;
  className?: string;
}) {
  const Icon = propertyIcon(kind, fieldKey);
  return <Icon aria-hidden className={cn("size-3.5 shrink-0 text-muted-foreground", className)} />;
}
