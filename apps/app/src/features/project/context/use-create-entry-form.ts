import { t } from "@lingui/core/macro";
import { agentsLocationOf } from "@meridian/contracts/agents";
import type { ProjectContextTreeScheme } from "@meridian/contracts/protocol";
import { classifyFiletype } from "@meridian/contracts/protocol";
import type { LucideIcon } from "lucide-react";
import { FileCode, Folder } from "lucide-react";
import { useDocumentSessionRegistry } from "@/client/account/account-context";
import { type InlineEdit, useInlineEdit } from "@/components/ui/use-inline-edit";
import { writeFirstAgentText } from "@/features/agents/agent-file-template";
import type { ContextCreateKind } from "./context-create-kind";
import {
  joinContextEntryPath,
  storedDocumentName,
  validateContextEntryName,
} from "./context-entry-name";
import { fileKindIcon } from "./context-file-icon";
import { useEntryActions } from "./entry-drag/entry-actions";

export type UseCreateEntryFormOptions = {
  projectId: string;
  scheme: ProjectContextTreeScheme;
  kind: ContextCreateKind;
  parentId: string;
  parent?: string;
  onDone: () => void;
  onCancel?: () => void;
  onCreated?: (node: string) => void;
};

export type CreateEntryForm = InlineEdit & {
  icon: LucideIcon;
  placeholder: string;
};

export function useCreateEntryForm({
  projectId,
  scheme,
  kind,
  parentId,
  parent = "",
  onDone,
  onCancel = onDone,
  onCreated,
}: UseCreateEntryFormOptions): CreateEntryForm {
  const actions = useEntryActions(projectId);
  const registry = useDocumentSessionRegistry();

  const inAgents = agentsLocationOf(scheme, parent.replace(/^\//, "")) !== null;
  const storeName = (typed: string) =>
    storedDocumentName(
      typed,
      inAgents ? { editable: true, extension: "", filetype: "source" } : undefined,
    );

  const form = useInlineEdit({
    initial: "",
    validate: (draft) => validateContextEntryName(draft, kind, storeName),
    onCommit: (typed) => {
      const stored = kind === "file" ? storeName(typed) : null;
      if (stored && !stored.ok) throw new Error(stored.message);
      const filetype = inAgents ? "source" : (stored?.filename.filetype ?? "markdown");
      if (stored && classifyFiletype(filetype).kind !== "tracked")
        throw new Error(t`This name can't be used. Try a different one.`);
      const made = (scheme === "user" ? actions.account : actions.project).create({
        parentId,
        name: stored?.name ?? typed,
        ...(kind === "folder"
          ? { kind: "folder" as const }
          : { kind: "document" as const, filetype }),
      });
      const path = joinContextEntryPath(parent, made.name);
      const location = kind === "file" ? agentsLocationOf(scheme, path.slice(1)) : null;
      if (location) void writeFirstAgentText(registry, projectId, made.node, location.path);
      onCreated?.(made.node);
      onDone();
    },
    onCancel,
  });

  const stored = kind === "file" ? storeName(form.draft) : null;
  return {
    ...form,
    icon:
      kind === "folder"
        ? Folder
        : inAgents
          ? FileCode
          : fileKindIcon(stored?.ok ? stored.name : form.draft),
    placeholder: kind === "folder" ? t`Folder name` : t`File name`,
  };
}
