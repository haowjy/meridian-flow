import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Turn } from "@meridian/contracts/protocol";
import { readHandoffSeed } from "@meridian/contracts/threads";
import { Forward } from "lucide-react";
import { useId, useRef, useState } from "react";
import { DisclosureMark } from "@/components/ui/marks";
import { ExpandableProse } from "../ClippedExpand";
import { useFocusWithinRow } from "../compaction/useFocusWithinRow";
import { SourceChatLink, useSourceThread } from "./SourceChatLink";

function readHandoffSeedModelText(turn: Turn): string | null {
  for (const block of turn.blocks) {
    if (block.blockType !== "custom") continue;
    const content = block.content as Record<string, unknown> | null;
    if (content?.kind !== "handoff-seed") continue;
    const props = content.props as Record<string, unknown> | null;
    if (typeof props?.modelText === "string" && props.modelText.trim().length > 0) {
      return props.modelText;
    }
  }
  return null;
}

export function HandoffSeedCard({ turn }: { turn: Turn }) {
  const seed = readHandoffSeed(turn);
  const modelText = readHandoffSeedModelText(turn);
  const source = useSourceThread(seed?.sourceThreadId ?? "", seed?.sourceTitle ?? null);
  const [open, setOpen] = useState(false);
  const panelId = useId();
  const sectionRef = useRef<HTMLElement>(null);
  const focusWithin = useFocusWithinRow(sectionRef);
  if (!seed) return null;
  const sourceFallbackName = t`the source chat`;

  return (
    <section
      ref={sectionRef}
      tabIndex={-1}
      {...focusWithin}
      aria-label={t`Handoff`}
      data-handoff-seed
      className="surface-card chat-card [--chat-card-radius:var(--radius-xl)] [--chat-card-border:var(--color-border-subtle)] shadow-raise outline-none"
    >
      <div className="relative flex items-center gap-[var(--chat-space-inline)]">
        <div className="grid size-7 shrink-0 place-items-center rounded-full bg-ink-fill text-muted-foreground">
          <Forward className="size-3.5" aria-hidden />
        </div>
        <p className="flex min-w-0 flex-1 items-baseline gap-1 text-xs text-muted-foreground">
          <Trans>
            <span className="shrink-0">Handed off from </span>
            <SourceChatLink
              threadId={seed.sourceThreadId}
              title={source.title}
              trashed={source.trashed}
              fallbackName={sourceFallbackName}
              className="relative z-10"
            />
          </Trans>
        </p>
        {modelText ? (
          <>
            <DisclosureMark open={open} className="shrink-0" />
            <button
              type="button"
              onClick={() => setOpen((value) => !value)}
              aria-expanded={open}
              aria-controls={panelId}
              aria-label={open ? t`Hide handoff context` : t`Show handoff context`}
              data-handoff-seed-toggle
              className="focus-ring absolute -inset-1 rounded-lg"
            />
          </>
        ) : null}
      </div>

      {open && modelText ? (
        <div
          id={panelId}
          data-handoff-seed-body
          className="mt-[var(--chat-space-block)] rounded-md bg-ink-fill px-2.5 py-2"
        >
          <ExpandableProse more={<Trans>Show all</Trans>}>
            <pre className="whitespace-pre-wrap break-words font-mono text-xs leading-relaxed text-muted-foreground">
              {modelText}
            </pre>
          </ExpandableProse>
        </div>
      ) : null}
    </section>
  );
}
