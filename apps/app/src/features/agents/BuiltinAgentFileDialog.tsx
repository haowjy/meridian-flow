import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentFileStatus } from "@meridian/contracts/agents";
import { useState } from "react";
import { useSavedAgentFile } from "@/client/query/useAgentFiles";
import { Button } from "@/components/ui/button";
import { AgentFileDialog } from "./AgentFileDialog";
import { TroubleChip } from "./AgentFileState";
import { fileTrouble } from "./findings";

export function BuiltinAgentFileDialog({
  file,
  onClose,
  onEditCopy,
}: {
  file: AgentFileStatus | null;
  onClose: () => void;
  onEditCopy?: (file: AgentFileStatus, text: string) => void;
}) {
  const [shown, setShown] = useState(file);
  if (file && file !== shown) setShown(file);
  const text = useSavedAgentFile(
    shown ? { level: "builtin", path: shown.path, saveId: null } : null,
  );
  const trouble = shown ? fileTrouble(shown) : null;
  const canEditCopy = Boolean(onEditCopy && shown && text.data !== undefined);
  return (
    <AgentFileDialog
      open={file !== null}
      onClose={onClose}
      title={shown?.slug ?? ""}
      description={
        shown?.kind === "skill" ? t`Built-in skill, read-only` : t`Built-in Agent, read-only`
      }
      titleExtra={shown && trouble ? <TroubleChip name={shown.slug} trouble={trouble} /> : null}
      headerActions={
        canEditCopy ? (
          <Button
            type="button"
            variant="quiet"
            size="sm"
            onClick={() => {
              if (shown && text.data !== undefined) onEditCopy?.(shown, text.data);
            }}
          >
            <Trans>Edit a copy</Trans>
          </Button>
        ) : null
      }
      text={text}
    />
  );
}
