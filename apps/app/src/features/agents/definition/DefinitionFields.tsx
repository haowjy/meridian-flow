import { Trans } from "@lingui/react/macro";
import type { AgentFiles, AgentFinding, AgentPackageStatus } from "@meridian/contracts/agents";
import type { Editor } from "@tiptap/core";
import { useRef } from "react";
import { cn } from "@/lib/utils";
import { AgentFields } from "./AgentFields";
import { AGENT_OWNED_KEYS, SKILL_OWNED_KEYS, useAnchoredFindings } from "./anchored-findings";
import type { DefinitionKind, ReadableDefinitionReading } from "./definition-reading";
import { ImportedFileHeader } from "./ImportedFileHeader";
import { SkillFields } from "./SkillFields";
import { useFieldWrite } from "./use-field-write";
import { useFrontmatterFeedback } from "./use-frontmatter-feedback";

export function DefinitionFields({
  projectId,
  scheme,
  path,
  editor,
  kind,
  slug,
  reading,
  filesQuery,
  status,
  fileFindings,
  editable,
  held,
  onRevealKey,
}: {
  projectId: string;
  scheme: "space" | "home";
  path: string;
  editor: Editor;
  kind: DefinitionKind;
  slug: string;
  reading: ReadableDefinitionReading;
  filesQuery: AgentFiles | null;
  status: AgentPackageStatus | undefined;
  fileFindings: readonly AgentFinding[];
  editable: boolean;
  held: boolean;
  onRevealKey: (key: string) => void;
}) {
  const containerRef = useRef<HTMLDivElement | null>(null);
  const write = useFieldWrite(editor, kind, slug);
  const ownedKeys = kind === "skill" ? SKILL_OWNED_KEYS : AGENT_OWNED_KEYS;
  const anchored = useAnchoredFindings(fileFindings, reading, kind, ownedKeys);
  const flashedFields = useFrontmatterFeedback({ editor, kind, slug, containerRef });

  return (
    <div
      ref={containerRef}
      data-definition-fields=""
      data-definition-kind={kind}
      data-definition-held={held || undefined}
    >
      <div className={cn(held && "opacity-55 transition-opacity")}>
        <ImportedFileHeader
          projectId={projectId}
          scheme={scheme}
          path={path}
          status={status}
          editable={editable && !held}
        />
        {kind === "skill" ? (
          <SkillFields
            editor={editor}
            slug={slug}
            reading={reading}
            findings={anchored}
            editable={editable}
            held={held}
            flashedFields={flashedFields}
            write={write}
            onRevealKey={onRevealKey}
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
            flashedFields={flashedFields}
            write={write}
            onRevealKey={onRevealKey}
          />
        )}
      </div>
      <div className="mt-4 mb-3.5 h-px bg-border-subtle" />
      <p className="mb-2 text-[0.6875rem] font-semibold tracking-caps text-muted-foreground uppercase">
        <Trans>Instructions</Trans>
      </p>
    </div>
  );
}

export function DefinitionFieldsSkeleton() {
  return (
    <div data-definition-fields-skeleton="" aria-hidden className="space-y-3 pb-4">
      <div className="h-7 w-44 animate-pulse rounded-md bg-ink-fill" />
      <div className="h-5 w-full max-w-md animate-pulse rounded-md bg-ink-fill" />
      <div className="space-y-2 pt-2">
        <div className="h-5 w-64 animate-pulse rounded-md bg-ink-fill" />
        <div className="h-5 w-52 animate-pulse rounded-md bg-ink-fill" />
      </div>
      <div className="mt-4 mb-3.5 h-px bg-border-subtle" />
    </div>
  );
}
