import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Turn } from "@meridian/contracts/protocol";
import { readHandoffSeed, readHandoffSeedModelText } from "@meridian/contracts/threads";
import { Forward } from "lucide-react";
import { useId, useRef, useState } from "react";
import { FoldToggle } from "@/components/ui/fold-toggle";
import { ExpandableProse } from "../ClippedExpand";
import { useFocusWithinRow } from "../compaction/useFocusWithinRow";
import { SourceChatLink, useSourceThread } from "./SourceChatLink";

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
      <div className="flex items-center gap-[var(--chat-space-inline)]">
        <div className="grid size-7 shrink-0 place-items-center rounded-full bg-ink-fill text-muted-foreground">
          <Forward className="size-3.5" aria-hidden />
        </div>
        <div className="flex min-w-0 flex-1 items-center gap-1 text-xs text-muted-foreground">
          {modelText ? (
            <FoldToggle
              open={open}
              onToggle={() => setOpen((value) => !value)}
              aria-controls={panelId}
              inline
              data-handoff-seed-toggle
              className="shrink-0"
            >
              <Trans>Handed off from</Trans>
            </FoldToggle>
          ) : (
            <span className="shrink-0">
              <Trans>Handed off from</Trans>
            </span>
          )}
          <SourceChatLink
            threadId={seed.sourceThreadId}
            title={source.title}
            trashed={source.trashed}
            fallbackName={sourceFallbackName}
          />
        </div>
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
