import type { Turn } from "@meridian/contracts/protocol";
import { readWriteTargetSwitch } from "@meridian/contracts/threads";
import { FilePen, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { TranscriptNotice } from "../TranscriptNotice";
import { writeTargetSwitchedCopy } from "./control-copy";

export function WriteTargetNotice({
  isDraft,
  label,
  children,
}: {
  isDraft: boolean;
  label: string;
  children?: ReactNode;
}) {
  const Icon = isDraft ? FilePen : Zap;
  return (
    <TranscriptNotice
      data-write-target-notice
      data-write-target={isDraft ? "draft" : "auto-apply"}
      mark={<Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
      label={label}
    >
      {children}
    </TranscriptNotice>
  );
}

export function AppliedWriteTargetNotice({ turn }: { turn: Turn }) {
  const facts = readWriteTargetSwitch(turn);
  if (!facts) return null;
  return (
    <WriteTargetNotice
      isDraft={facts.draftId !== null}
      label={writeTargetSwitchedCopy(facts.draftId, facts.draftLabel)}
    />
  );
}
