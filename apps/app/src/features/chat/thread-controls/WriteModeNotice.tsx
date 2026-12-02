import type { Turn } from "@meridian/contracts/protocol";
import { readWriteModeSwitch } from "@meridian/contracts/threads";
import type { AiWriteMode } from "@meridian/contracts/works";
import { FilePen, Zap } from "lucide-react";
import type { ReactNode } from "react";
import { TranscriptNotice } from "../TranscriptNotice";
import { writeModeSwitchedCopy } from "./control-copy";

export function WriteModeNotice({
  mode,
  label,
  children,
}: {
  mode: AiWriteMode;
  label: string;
  children?: ReactNode;
}) {
  const Icon = mode === "draft" ? FilePen : Zap;
  return (
    <TranscriptNotice
      data-write-mode-notice
      data-write-mode={mode}
      mark={<Icon aria-hidden className="size-3.5 shrink-0 text-muted-foreground" />}
      label={label}
    >
      {children}
    </TranscriptNotice>
  );
}

export function AppliedWriteModeNotice({ turn }: { turn: Turn }) {
  const facts = readWriteModeSwitch(turn);
  if (!facts) return null;
  return <WriteModeNotice mode={facts.mode} label={writeModeSwitchedCopy(facts.mode)} />;
}
