import type { AccountRecentItem } from "@/client/recents";
import type { useOpenProjectDocument } from "./open-project-document";

export async function openRecent(
  item: AccountRecentItem,
  ports: {
    projectId: string;
    editorWorkId: string | null;
    openDocument: ReturnType<typeof useOpenProjectDocument>;
  },
  leaving?: true,
): Promise<boolean> {
  const outcome = await ports.openDocument({
    documentId: item.documentId,
    workId: ports.editorWorkId ?? undefined,
    ...(leaving ? { replace: true, fallsBack: true } : {}),
  });
  return outcome.kind === "committed";
}
