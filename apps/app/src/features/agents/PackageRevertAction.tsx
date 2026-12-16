import { plural, t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import {
  type RevertPackageRequest,
  revertPackageResponseSchema,
  undoRevertResponseSchema,
} from "@meridian/contracts/agents";
import { useAgentCommands } from "@/client/query/agent-commands";
import { RowWord } from "@/components/app/RowWord";
import { Button } from "@/components/ui/button";
import type { PackageRef } from "./package-reference";

export function usePackageReverts(projectId: string, surface: string) {
  const commands = useAgentCommands(projectId, surface);
  return (pkg: PackageRef, to: RevertPackageRequest["to"], paths?: string[]) => {
    const record = commands.record(
      "agent_revert",
      pkg,
      (request) => request.to === to && JSON.stringify(request.paths) === JSON.stringify(paths),
    );
    const undo =
      record &&
      commands.record(
        "agent_revert_undo",
        pkg,
        (request) => request.revertCommandId === record.sendId,
      );
    const failure = undo?.state === "never" ? undo : record?.state === "never" ? record : undefined;
    const outcome =
      record?.state === "done" ? revertPackageResponseSchema.parse(record.outcome?.result) : null;
    const kept =
      undo?.state === "done"
        ? undoRevertResponseSchema.parse(undo.outcome?.result).kept.length
        : (outcome?.reverted.filter((entry) => entry.outcome === "kept").length ?? 0);
    const pending = record?.state === "sending";
    const undoable = outcome?.undoable && !undo;
    const label = to === "saved" ? t`Discard` : t`Take upstream's`;
    return {
      pending,
      observed: record?.observed,
      apply: () => void commands.submit("agent_revert", pkg, { to, paths }),
      label,
      failure:
        failure &&
        (failure === undo
          ? t`Couldn't undo`
          : to === "saved"
            ? t`Couldn't discard`
            : t`Couldn't take upstream's version`),
      result: kept
        ? plural(kept, { one: "# file kept", other: "# files kept" })
        : undo
          ? t`Undone`
          : to === "saved"
            ? t`Changes discarded`
            : t`Upstream version taken`,
      undone: Boolean(undo && undo.state !== "never"),
      undoable,
      act: () => {
        if (failure) commands.retry(failure.id);
        else if (undoable && record)
          void commands.submit("agent_revert_undo", pkg, { revertCommandId: record.sendId });
        else if (!pending) void commands.submit("agent_revert", pkg, { to, paths });
      },
    };
  };
}

export function PackageRevertAction({
  action,
  available,
  label,
}: {
  action: ReturnType<ReturnType<typeof usePackageReverts>>;
  available: boolean;
  label?: string;
}) {
  if (action.failure)
    return (
      <RowWord
        tone="warning"
        word={<Trans>Retry</Trans>}
        label={t`Retry: ${action.label}`}
        sentence={action.failure}
        onAction={action.act}
      />
    );
  if (action.undoable && (!available || !action.observed))
    return <RowWord word={<Trans>Undo</Trans>} sentence={action.result} onAction={action.act} />;
  if (action.undone && !available)
    return <RowWord tone="done" word={<Trans>Undone</Trans>} sentence={action.result} />;
  if (!available && !action.pending) return null;
  return (
    <Button
      type="button"
      variant="quiet"
      size="xs"
      aria-label={label ?? action.label}
      disabled={action.pending}
      onClick={(event) => {
        event.stopPropagation();
        action.apply();
      }}
    >
      {action.label}
    </Button>
  );
}
