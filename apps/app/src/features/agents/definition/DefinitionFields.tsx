import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFiles, AgentFinding } from "@meridian/contracts/agents";
import type { Editor } from "@tiptap/core";
import { AlertTriangle, ChevronRight, CircleAlert } from "lucide-react";
import { type KeyboardEvent, useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useModelOptions } from "@/client/query/useModelOptions";
import { cn } from "@/lib/utils";
import { AgentFields } from "./AgentFields";
import { AGENT_OWNED_KEYS, SKILL_OWNED_KEYS, useAnchoredFindings } from "./anchored-findings";
import type { DefinitionKind, ReadableDefinitionReading } from "./definition-reading";
import { summarizeAgentCard, summarizeSkillCard } from "./property-summaries";
import { SkillFields } from "./SkillFields";
import { useFieldWrite } from "./use-field-write";
import { useFrontmatterFeedback } from "./use-frontmatter-feedback";

export function DefinitionFields({
  projectId,
  editor,
  kind,
  slug,
  reading,
  filesQuery,
  fileFindings,
  editable,
  held,
}: {
  projectId: string;
  editor: Editor;
  kind: DefinitionKind;
  slug: string;
  reading: ReadableDefinitionReading;
  filesQuery: AgentFiles | null;
  fileFindings: readonly AgentFinding[];
  editable: boolean;
  held: boolean;
}) {
  const containerRef = useRef<HTMLElement | null>(null);
  const [cardOpen, setCardOpen] = useState(false);
  const [openFieldId, setOpenFieldId] = useState<string | null>(null);
  const write = useFieldWrite(editor, kind, slug);
  const ownedKeys = kind === "skill" ? SKILL_OWNED_KEYS : AGENT_OWNED_KEYS;
  const anchored = useAnchoredFindings(fileFindings, reading, kind, ownedKeys);
  const modelQuery = useModelOptions(kind === "agent");

  const handleJumpToField = useCallback((fieldId: string) => {
    setCardOpen(true);
    setOpenFieldId(fieldId);
  }, []);

  const flashedFields = useFrontmatterFeedback({
    editor,
    kind,
    slug,
    containerRef,
    onJumpToField: handleJumpToField,
  });

  // Close the open field row when clicking outside it (ignoring portalled menus/dialogs).
  useEffect(() => {
    if (!openFieldId) return;
    const onPointerDown = (event: PointerEvent) => {
      const target = event.target as HTMLElement | null;
      if (!target) return;
      if (
        target.closest(
          "[data-radix-popper-content-wrapper], [role='dialog'], [role='menu'], [role='listbox']",
        )
      ) {
        return;
      }
      const openRow = containerRef.current?.querySelector(
        `[data-definition-field="${CSS.escape(openFieldId)}"]`,
      );
      if (openRow?.contains(target)) return;
      setOpenFieldId(null);
    };
    document.addEventListener("pointerdown", onPointerDown);
    return () => document.removeEventListener("pointerdown", onPointerDown);
  }, [openFieldId]);

  const handleKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== "Escape" || !openFieldId || event.defaultPrevented) return;
    if (!(event.target instanceof Node) || !event.currentTarget.contains(event.target)) return;
    event.preventDefault();
    const closingId = openFieldId;
    setOpenFieldId(null);
    requestAnimationFrame(() => {
      const trigger = containerRef.current?.querySelector<HTMLButtonElement>(
        `[data-definition-field="${CSS.escape(closingId)}"] > button`,
      );
      trigger?.focus();
    });
  };

  const toggleField = useCallback((id: string) => {
    setOpenFieldId((current) => (current === id ? null : id));
  }, []);

  const cardSummary = useMemo(
    () =>
      kind === "skill" ? summarizeSkillCard(reading) : summarizeAgentCard(reading, modelQuery.data),
    [kind, modelQuery.data, reading],
  );

  const errorCount = fileFindings.filter((f) => f.severity === "error").length;
  const warningCount = fileFindings.filter((f) => f.severity === "warning").length;

  return (
    <section
      ref={containerRef}
      data-definition-fields=""
      data-definition-kind={kind}
      data-definition-held={held || undefined}
      aria-label={t`Properties`}
      onKeyDown={handleKeyDown}
      className="@container/definition mb-4 rounded-md border border-border-subtle bg-ink-fill/40"
    >
      <button
        type="button"
        data-definition-properties-toggle=""
        aria-expanded={cardOpen}
        onClick={() => {
          setCardOpen((current) => {
            if (current) setOpenFieldId(null);
            return !current;
          });
        }}
        className="focus-ring flex w-full cursor-pointer items-center gap-2 rounded-md px-3 py-1.5 text-left text-xs text-muted-foreground transition-colors hover:text-foreground max-md:min-h-10 coarse:min-h-10"
      >
        <ChevronRight
          aria-hidden
          className={cn(
            "size-3 shrink-0 transition-transform duration-150 motion-reduce:transition-none",
            cardOpen && "rotate-90",
          )}
        />
        <span className={cn("shrink-0 font-medium", cardOpen && "text-foreground/90")}>
          <Trans>Properties</Trans>
        </span>
        {!cardOpen && cardSummary ? (
          <span className="min-w-0 flex-1 truncate font-normal text-muted-foreground">
            {cardSummary}
          </span>
        ) : (
          <span className="flex-1" />
        )}
        {!cardOpen && errorCount > 0 ? (
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-destructive">
            <CircleAlert aria-hidden className="size-3.5" />
            <span>{plural(errorCount, { one: "# error", other: "# errors" })}</span>
          </span>
        ) : !cardOpen && warningCount > 0 ? (
          <span className="inline-flex shrink-0 items-center gap-1 font-medium text-warning-ink">
            <AlertTriangle aria-hidden className="size-3.5" />
            <span>{plural(warningCount, { one: "# warning", other: "# warnings" })}</span>
          </span>
        ) : null}
      </button>

      {cardOpen ? (
        <div
          className={cn(
            "border-t border-border-subtle px-1.5 py-1.5",
            held && "opacity-55 transition-opacity",
          )}
        >
          {kind === "skill" ? (
            <SkillFields
              editor={editor}
              slug={slug}
              reading={reading}
              findings={anchored}
              editable={editable}
              held={held}
              openFieldId={openFieldId}
              onToggleField={toggleField}
              onOpenField={setOpenFieldId}
              flashedFields={flashedFields}
              write={write}
            />
          ) : (
            <AgentFields
              projectId={projectId}
              editor={editor}
              slug={slug}
              reading={reading}
              filesQuery={filesQuery}
              findings={anchored}
              editable={editable}
              held={held}
              openFieldId={openFieldId}
              onToggleField={toggleField}
              onOpenField={setOpenFieldId}
              flashedFields={flashedFields}
              write={write}
            />
          )}
        </div>
      ) : null}
    </section>
  );
}

export function DefinitionFieldsSkeleton() {
  return (
    <div
      data-definition-fields-skeleton=""
      aria-hidden
      className="mb-4 flex h-8 items-center gap-2 rounded-md border border-border-subtle bg-ink-fill/40 px-3"
    >
      <div className="h-3 w-16 animate-pulse rounded bg-ink-fill-strong" />
      <div className="h-3 w-48 animate-pulse rounded bg-ink-fill-strong" />
    </div>
  );
}
