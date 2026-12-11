import { cn } from "@/lib/utils";
import { DocumentMarkdown } from "./DocumentMarkdown";
import type { MarkdownReferenceOccurrence, MarkdownSkillOccurrence } from "./reference-occurrences";
import { TranscriptReferenceContext } from "./TranscriptReference";

type MarkdownBaseProps = {
  children: string;
  variant?: "compact";
  className?: string;
  breaks?: boolean;
  references?: readonly MarkdownReferenceOccurrence[];
  skills?: readonly MarkdownSkillOccurrence[];
  onOpenReference?: (documentId: string, options?: { background?: boolean; uri?: string }) => void;
};

type MarkdownProps = MarkdownBaseProps &
  ({ mode: "streaming"; streamId: string } | { mode?: "static"; streamId?: string });

export function Markdown({
  children,
  variant,
  mode = "static",
  streamId,
  className,
  breaks = false,
  references,
  skills,
  onOpenReference,
}: MarkdownProps) {
  return (
    <TranscriptReferenceContext.Provider value={{ onOpen: onOpenReference }}>
      <DocumentMarkdown
        source={children}
        breaks={breaks}
        streaming={mode === "streaming"}
        streamId={streamId}
        references={references}
        skills={skills}
        className={cn(
          "prose-tokens document-prose document-prose--chat",
          variant === "compact" && "text-tier-compact",
          className,
        )}
      />
    </TranscriptReferenceContext.Provider>
  );
}
