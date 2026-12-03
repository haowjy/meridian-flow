import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { AgentPackageStatus } from "@meridian/contracts/agents";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import { useWorks } from "@/client/query/useWorks";
import { notifyFailure } from "@/components/app/failure-toast";
import { dragEntry } from "@/features/project/context/entry-drag/entry";
import { useCopyEntries } from "@/features/project/context/entry-drag/execute-copy";
import type { ReadyCopy } from "@/features/project/context/entry-drag/move-plan";
import { useOpenDocumentInEditor } from "@/features/project/routing/use-open-document-in-editor";
import { editCopyOf } from "../agent-entry-actions";
import type { PackageRef } from "../package-save";
import { UpstreamFileActions } from "../UpstreamFileActions";

export function ImportedFileHeader({
  projectId,
  scheme,
  path,
  status,
  documentId,
  upstreamPath,
  editedFromUpstream,
  pkg,
  editable,
}: {
  projectId: string;
  scheme: "space" | "home";
  path: string;
  status: AgentPackageStatus | undefined;
  documentId: string;
  upstreamPath: string;
  editedFromUpstream: boolean;
  pkg: PackageRef;
  editable: boolean;
}) {
  const { noWork } = useWorks(projectId);
  const trees = useProjectTrees(projectId);
  const copyEntries = useCopyEntries(projectId);
  const openDocument = useOpenDocumentInEditor();

  const summary = status?.import;
  if (!status?.folder || !summary) return null;

  const projectSource = trees.sources.find((source) => source.scheme === "space");
  const homeSource = trees.sources.find((source) => source.scheme === "home");
  const projectTree = projectSource ? trees.tree(projectSource.id) : null;
  const sourceTree =
    scheme === "home" ? (homeSource ? trees.tree(homeSource.id) : null) : projectTree;
  const entry = sourceTree?.findPath(path) ?? null;
  const copyTarget =
    editable && sourceTree && projectTree && entry
      ? editCopyOf(sourceTree, projectTree, scheme, entry)
      : null;

  const onEditCopy = () => {
    if (!copyTarget || !projectTree) return;
    if (copyTarget.kind === "open") {
      if (copyTarget.file) {
        openDocument({ scheme: "space", path: copyTarget.file.path });
      } else {
        notifyFailure({ key: "agent-edit-copy", title: t`Couldn't open` });
      }
      return;
    }
    const workId = noWork?.id ?? null;
    const { ref, name, view } = dragEntry(copyTarget.sourceEntry);
    const plan: ReadyCopy = {
      kind: "ready",
      destinationName: copyTarget.destinationName,
      scheme: "space",
      area: {
        scheme: "space",
        owner: { workId },
        tree: projectTree,
        writable: true,
      },
      into: copyTarget.into,
      createFolders: copyTarget.createFolders,
      copies: [
        {
          entry: ref,
          name,
          view,
          place: { scheme, owner: { workId }, path: copyTarget.sourceEntry.path },
        },
      ],
    };
    void copyEntries(plan)
      .then((copied) => {
        if (copied === undefined) return;
        if (copied === false) throw new Error("Copy did not place the Agent files");
        const file = copied.find(
          ({ kind, copiedFrom }) => kind === "file" && copiedFrom === copyTarget.openFromId,
        );
        if (!file) throw new Error("Copy did not place the Agent file");
        const destPath =
          copyTarget.sourceEntry.kind === "dir"
            ? `/.mars/skills/${copyTarget.sourceEntry.name}/SKILL.md`
            : `/.mars/agents/${copyTarget.sourceEntry.name}`;
        openDocument({ scheme: "space", path: destPath });
      })
      .catch((detail) => {
        notifyFailure({ key: "agent-edit-copy", title: t`Couldn't copy`, detail });
      });
  };

  const label = summary.version ? `${summary.title} ${summary.version}` : summary.title;

  return (
    <div
      data-definition-origin=""
      className="mb-4 flex flex-wrap items-baseline gap-x-3 gap-y-1 text-xs text-muted-foreground"
    >
      <span>
        <Trans>From {label}</Trans>
      </span>
      {copyTarget ? (
        <button
          type="button"
          onClick={onEditCopy}
          className="focus-ring rounded-xs font-medium text-jade-text hover:underline"
        >
          <Trans>Edit a copy</Trans>
        </button>
      ) : null}
      {editedFromUpstream ? (
        <UpstreamFileActions
          projectId={projectId}
          pkg={pkg}
          path={upstreamPath}
          status={status}
          documentId={documentId}
          writable={editable}
        />
      ) : null}
    </div>
  );
}
