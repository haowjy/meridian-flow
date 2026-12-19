import { t } from "@lingui/core/macro";
import { agentsLocationOf } from "@meridian/contracts/agents";
import { normalEntryName } from "@meridian/contracts/context-entry-validation";
import {
  classifyFiletype,
  fileKindOf,
  type ProjectContextTreeScheme,
  sourceAddress,
} from "@meridian/contracts/protocol";
import type { LucideIcon } from "lucide-react";
import { FileCode, Folder } from "lucide-react";
import { useDocumentSessionRegistry } from "@/client/account/account-context";
import { scratchListOf } from "@/client/query/useProjectTree";
import { type InlineEdit, useInlineEdit } from "@/components/ui/use-inline-edit";
import { makeFolders } from "@/core/project-tree/tree-actions";
import type { TreeView } from "@/core/project-tree/tree-view";
import { writeFirstAgentText } from "@/features/agents/agent-file-template";
import type { ContextCreateKind } from "./context-create-kind";
import { joinContextEntryPath, validateContextEntryName } from "./context-entry-name";
import { fileKindIcon } from "./context-file-icon";
import { useEntryActions } from "./entry-drag/entry-actions";

import { useScopeScratchSource } from "./use-scratch-trees";

export type UseCreateEntryFormOptions = {
  projectId: string;
  scheme: ProjectContextTreeScheme;
  kind: ContextCreateKind;
  parentId: string;
  parent?: string;
  tree?: TreeView;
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
  tree,
  onDone,
  onCancel = onDone,
  onCreated,
}: UseCreateEntryFormOptions): CreateEntryForm {
  const actions = useEntryActions(projectId);
  const registry = useDocumentSessionRegistry();
  const scratch = useScopeScratchSource(scheme === "scratch" ? projectId : "");

  /** A new file's stored name and type, as a typed name decides them. */
  const storeName = (typed: string) => {
    const leaf = normalEntryName(typed);
    const kind = fileKindOf({
      address: sourceAddress(scheme, joinContextEntryPath(parent, leaf)),
      arrival: "typed",
    });
    return kind.ok ? kind.value : { name: leaf, filetype: "markdown" as const };
  };

  const form = useInlineEdit({
    initial: "",
    validate: validateContextEntryName,
    onCommit: (typed) => {
      const stored = kind === "file" ? storeName(typed) : null;
      const filetype = stored?.filetype ?? "markdown";
      if (stored && classifyFiletype(filetype).kind !== "tracked")
        throw new Error(t`This name can't be used. Try a different one.`);
      const list = tree
        ? actions.inList(tree.list)
        : scheme === "scratch"
          ? actions.inList(scratchListOf(scratch?.owner ?? {}) ?? undefined)
          : scheme === "home"
            ? actions.account
            : actions.project;
      const targetParentId =
        !parentId && parent && tree ? makeFolders(tree, list, parent) : parentId;
      const made = list.create({
        parentId: targetParentId,
        name: stored?.name ?? typed,
        ...(kind === "folder"
          ? { kind: "folder" as const }
          : { kind: "document" as const, filetype }),
      });
      const path = joinContextEntryPath(parent, made.name);
      const location =
        kind === "file" && filetype === "markdown"
          ? agentsLocationOf(sourceAddress(scheme, path))
          : null;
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
        : stored?.filetype === "source"
          ? FileCode
          : fileKindIcon(stored?.name ?? form.draft),
    placeholder: kind === "folder" ? t`Folder name` : t`File name`,
  };
}
