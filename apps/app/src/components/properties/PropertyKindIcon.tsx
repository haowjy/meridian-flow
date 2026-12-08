import { AlignLeft, Braces, Calendar, Hash, List, ToggleLeft } from "lucide-react";
import type { PropertyKind } from "@/core/properties/property-kind";
import { cn } from "@/lib/utils";

export function PropertyKindIcon({ kind, className }: { kind: PropertyKind; className?: string }) {
  const iconClass = cn("size-3.5 shrink-0 text-muted-foreground", className);
  switch (kind) {
    case "boolean":
      return <ToggleLeft aria-hidden className={iconClass} />;
    case "number":
      return <Hash aria-hidden className={iconClass} />;
    case "date":
      return <Calendar aria-hidden className={iconClass} />;
    case "list":
      return <List aria-hidden className={iconClass} />;
    case "complex":
      return <Braces aria-hidden className={iconClass} />;
    default:
      return <AlignLeft aria-hidden className={iconClass} />;
  }
}
