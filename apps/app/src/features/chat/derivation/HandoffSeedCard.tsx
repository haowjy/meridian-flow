import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { Turn } from "@meridian/contracts/protocol";
import { readHandoffSeed } from "@meridian/contracts/threads";
import { Forward } from "lucide-react";
import { useRef } from "react";
import { useFocusWithinRow } from "../compaction/useFocusWithinRow";
import { SourceChatLink, useSourceThread } from "./SourceChatLink";

export function HandoffSeedCard({ turn }: { turn: Turn }) {
  const seed = readHandoffSeed(turn);
  const source = useSourceThread(seed?.sourceThreadId ?? "", seed?.sourceTitle ?? null);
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
        <p className="flex min-w-0 items-baseline gap-1 text-xs text-muted-foreground">
          <Trans>
            <span className="shrink-0">Handed off from </span>
            <SourceChatLink
              threadId={seed.sourceThreadId}
              title={source.title}
              trashed={source.trashed}
              fallbackName={sourceFallbackName}
            />
          </Trans>
        </p>
      </div>
    </section>
  );
}
