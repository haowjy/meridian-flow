import { useRef } from "react";
import {
  DocumentBottomNoticePortal,
  useHasDocumentStateSlot,
} from "@/features/editor/document-state-slot";
import { useOptionalPanePlace } from "@/features/project/pane-place";
import { useFocusSuccession } from "@/lib/focus-follow";
import { DraftNoticeLine, useDocumentNotice } from "./CommandNotice";
import { useDraftPage } from "./review-mode";

export function PageNotice({
  projectId,
  documentId,
  inline = false,
}: {
  projectId: string;
  documentId: string;
  inline?: boolean;
}) {
  const page = useDraftPage();
  const draftId = page?.documentId === documentId ? page.draftId : null;
  const notice = useDocumentNotice(projectId, documentId, draftId);
  const foot = useRef<HTMLDivElement>(null);
  const hasHost = useHasDocumentStateSlot();
  useFocusSuccession(foot, true, pageProse);

  const content = (
    <div ref={foot} data-page-notice className="flex max-w-full justify-center empty:hidden">
      {notice ? (
        <DraftNoticeLine
          notice={notice}
          className="surface-float pointer-events-auto max-w-full rounded-full pr-1 pl-3"
        />
      ) : null}
    </div>
  );

  if (inline) return content;
  if (hasHost) return <DocumentBottomNoticePortal>{content}</DocumentBottomNoticePortal>;
  return (
    <div className="pointer-events-none absolute inset-x-3 bottom-3 z-20 flex justify-center">
      {content}
    </div>
  );
}

const pageProse = (foot: HTMLElement) =>
  foot.closest("[data-paint-frame]")?.querySelector<HTMLElement>('[contenteditable="true"]') ??
  null;

/** A chat in the main pane stands where the landing would: it shows the notices sent there. */
export function ChatPaneNotice({ projectId }: { projectId: string }) {
  const inMain = useOptionalPanePlace() === "main";
  const notice = useDocumentNotice(projectId, null);
  if (!inMain || !notice) return null;
  return (
    <div className="mb-2 flex justify-center">
      <DraftNoticeLine
        notice={notice}
        className="surface-float max-w-full rounded-full pr-1 pl-3"
      />
    </div>
  );
}
