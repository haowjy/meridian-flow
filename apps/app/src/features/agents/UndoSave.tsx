import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useAgentCommands } from "@/client/query/agent-commands";
import { useAgentFiles } from "@/client/query/useAgentFiles";
import { RowWord } from "@/components/app/RowWord";
import { type PackageRef, packageLabel, statusOf } from "./package-reference";

export function UndoSave({
  projectId,
  pkg,
  saveId,
  surface = "receipt",
}: {
  projectId: string;
  pkg: PackageRef;
  saveId: string;
  surface?: string;
}) {
  const saves = useAgentCommands(projectId, surface);
  const status = statusOf(useAgentFiles(projectId)?.packages, pkg);
  const record = saves.record("agent_save_undo", pkg, (request) => request.saveId === saveId);
  const label = packageLabel(pkg);
  if (!status) return null;
  if (status.undoable?.saveId !== saveId) {
    if (status.saveId === saveId && !status.undoneSaveIds.includes(saveId)) return null;
    const undone = status.undoneSaveIds.includes(saveId);
    return <RowWord tone="done" word={undone ? <Trans>Undone</Trans> : <Trans>Unchanged</Trans>} />;
  }
  return (
    <RowWord
      tone={record?.state === "never" ? "warning" : "action"}
      word={record?.state === "never" ? <Trans>Retry</Trans> : <Trans>Undo</Trans>}
      label={t`Undo save of ${label}`}
      sentence={record?.state === "never" ? t`Couldn't undo` : undefined}
      onAction={() =>
        record?.state === "never"
          ? saves.retry(record.id)
          : void saves.submit("agent_save_undo", pkg, { saveId })
      }
    />
  );
}
