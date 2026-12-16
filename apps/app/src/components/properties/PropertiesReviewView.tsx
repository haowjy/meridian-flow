import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { JsonValue } from "@meridian/contracts/threads";
import { readFrontmatter } from "@meridian/markup/frontmatter";
import { Chip } from "@/components/ui/chip";
import { inferPropertyKind, isPrimitiveList } from "@/core/properties/property-kind";
import { i18n } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { PropertyKindIcon } from "./PropertyKindIcon";

type DiffRow =
  | { kind: "same"; key: string; value: JsonValue }
  | { kind: "added"; key: string; value: JsonValue }
  | { kind: "removed"; key: string; value: JsonValue }
  | { kind: "changed"; key: string; before: JsonValue; after: JsonValue };

function sameJsonValue(a: JsonValue, b: JsonValue): boolean {
  return JSON.stringify(a) === JSON.stringify(b);
}

function diffProperties(
  beforeEntries: readonly { key: string; value: JsonValue }[],
  afterEntries: readonly { key: string; value: JsonValue }[],
): DiffRow[] {
  const beforeMap = new Map(beforeEntries.map((entry) => [entry.key, entry.value]));
  const afterMap = new Map(afterEntries.map((entry) => [entry.key, entry.value]));
  const rows: DiffRow[] = [];
  const emitted = new Set<string>();

  for (const entry of afterEntries) {
    emitted.add(entry.key);
    if (!beforeMap.has(entry.key)) {
      rows.push({ kind: "added", key: entry.key, value: entry.value });
    } else {
      const prev = beforeMap.get(entry.key) as JsonValue;
      if (sameJsonValue(prev, entry.value)) {
        rows.push({ kind: "same", key: entry.key, value: entry.value });
      } else {
        rows.push({ kind: "changed", key: entry.key, before: prev, after: entry.value });
      }
    }
  }

  for (const entry of beforeEntries) {
    if (!afterMap.has(entry.key) && !emitted.has(entry.key)) {
      rows.push({ kind: "removed", key: entry.key, value: entry.value });
    }
  }

  return rows;
}

function formatIsoDate(value: string): string {
  const [year, month, day] = value.split("-").map(Number);
  return new Intl.DateTimeFormat(i18n.locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day)));
}

function formatIsoDateTime(value: string): string {
  const [datePart, timePart] = value.split("T");
  const [year, month, day] = datePart.split("-").map(Number);
  const [hour, minute, second = 0] = timePart.split(":").map(Number);
  return new Intl.DateTimeFormat(i18n.locale, {
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, month - 1, day, hour, minute, second)));
}

function ReadOnlyValue({ value, struck = false }: { value: JsonValue; struck?: boolean }) {
  const kind = inferPropertyKind(value);
  if (kind === "list" && isPrimitiveList(value)) {
    if (value.length === 0) {
      return (
        <span className={cn("text-xs text-muted-foreground/70", struck && "line-through")}>
          <Trans>Empty</Trans>
        </span>
      );
    }
    return (
      <span className="inline-flex flex-wrap items-center gap-1">
        {value.map((item, idx) => (
          <Chip
            key={`${String(item)}-${idx}`}
            kind="label"
            tone={struck ? "destructive" : "neutral"}
            className={cn("py-0.5 font-normal", struck ? "line-through" : "text-foreground")}
          >
            <span className="truncate">{String(item)}</span>
          </Chip>
        ))}
      </span>
    );
  }
  if (kind === "boolean" && typeof value === "boolean") {
    return (
      <span className={cn("text-xs", struck && "text-destructive/80 line-through")}>
        {value ? t`Yes` : t`No`}
      </span>
    );
  }
  if (kind === "complex") {
    return (
      <span className={cn("text-xs text-muted-foreground", struck && "line-through")}>
        <Trans>An Agent can change this</Trans>
      </span>
    );
  }
  const text =
    value === null || value === ""
      ? t`Empty`
      : kind === "date" && typeof value === "string"
        ? formatIsoDate(value)
        : kind === "datetime" && typeof value === "string"
          ? formatIsoDateTime(value)
          : String(value);
  return (
    <span
      className={cn(
        "text-xs break-words",
        value === null || value === "" ? "text-muted-foreground/70" : "text-foreground",
        kind === "number" || kind === "date" || kind === "datetime" ? "tabular-nums" : "",
        struck && "text-destructive/80 line-through",
      )}
    >
      {text}
    </span>
  );
}

export function PropertiesReviewView({
  beforeText,
  afterText,
}: {
  beforeText: string | null;
  afterText: string | null;
}) {
  const before = beforeText === null ? null : readFrontmatter(beforeText);
  const after = afterText === null ? null : readFrontmatter(afterText);

  if (before?.readable === false || after?.readable === false) {
    return (
      <p className="py-1 text-xs text-muted-foreground">
        <Trans>These properties changed and can't be shown here. An Agent can edit them.</Trans>
      </p>
    );
  }

  const rows = diffProperties(before?.entries ?? [], after?.entries ?? []);
  if (rows.length === 0) {
    return (
      <p className="py-1 text-xs text-muted-foreground">
        <Trans>No properties</Trans>
      </p>
    );
  }

  return (
    <div className="@container/properties flex flex-col gap-0.5" data-properties-review>
      {rows.map((row) => {
        const displayValue = row.kind === "changed" ? row.after : row.value;
        const propKind = inferPropertyKind(displayValue);
        return (
          <div
            key={row.key}
            data-property-diff={row.kind}
            className={cn(
              "flex w-full items-start gap-2 rounded-sm px-1.5 py-1 text-xs @max-sm/frontmatter:flex-col @max-sm/frontmatter:gap-1",
              row.kind === "added" && "bg-diff-add",
              row.kind === "removed" && "bg-diff-del",
            )}
          >
            <div className="flex w-36 shrink-0 items-center gap-2 py-0.5 @max-sm/frontmatter:w-auto">
              <PropertyKindIcon kind={propKind} fieldKey={row.key} />
              <span
                className={cn(
                  "min-w-0 truncate text-xs text-muted-foreground",
                  row.kind === "removed" &&
                    "text-destructive/80 line-through decoration-diff-del-strike",
                )}
              >
                {row.key}
              </span>
            </div>
            <div className="flex min-w-0 flex-1 flex-wrap items-center gap-2 px-2 py-0.5 @max-sm/frontmatter:px-0">
              {row.kind === "changed" ? (
                <>
                  <span className="inline-flex items-center">
                    <ReadOnlyValue value={row.before} struck />
                  </span>
                  <span className="inline-flex items-center rounded-sm bg-diff-add px-1 py-0.5">
                    <ReadOnlyValue value={row.after} />
                  </span>
                </>
              ) : row.kind === "removed" ? (
                <ReadOnlyValue value={row.value} struck />
              ) : (
                <ReadOnlyValue value={row.value} />
              )}
            </div>
          </div>
        );
      })}
    </div>
  );
}
