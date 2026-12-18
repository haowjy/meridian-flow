import { Trans } from "@lingui/react/macro";
import { AlertCircle } from "lucide-react";
import { documentDownloadUrl } from "@/client/api/figures-api";
import { useProjectContextRead } from "@/client/query/useProjectContextRead";
import { useProjectTrees } from "@/client/query/useProjectTrees";
import type { ServerOpenDocument } from "@/client/stores";
import { DelayedContentSkeleton } from "@/components/app/DelayedContentSkeleton";
import { useTreeVersion } from "@/core/project-tree/tree-version";
import { MainSurface } from "@/features/editor/MainSurface";
import { previewKind } from "./preview-kind";
import { BinaryFallbackViewer } from "./viewers/BinaryFallbackViewer";
import { ImageViewer, imageViewerFooter } from "./viewers/ImageViewer";
import { PdfViewer } from "./viewers/PdfViewer";
import { ReadOnlyViewerFrame } from "./viewers/ReadOnlyViewerFrame";
import { TextViewer } from "./viewers/TextViewer";

export type ContextViewerHostProps = {
  projectId: string;
  document: ServerOpenDocument;
  inMain?: boolean;
};

export function ContextViewerHost({ projectId, document, inMain = false }: ContextViewerHostProps) {
  // A stored file's bytes belong to the view: a Work shows its draft's.
  const version = useTreeVersion();
  const draftId = version.view.draft;
  const file = useProjectTrees(projectId, { version }).find(document.documentId)?.file;
  const read = useProjectContextRead(projectId, document.documentId, {
    revision: file && !file.editable ? file.storageKey : undefined,
    draftId,
  });
  return (
    <MainSurface
      joined={inMain && read.status !== "loading"}
      className="flex h-full min-h-0 flex-col"
    >
      <ViewerContent
        document={document}
        read={read}
        downloadUrl={documentDownloadUrl(document.documentId, draftId)}
      />
    </MainSurface>
  );
}

function ViewerContent({
  document,
  read,
  downloadUrl,
}: {
  document: ContextViewerHostProps["document"];
  read: ReturnType<typeof useProjectContextRead>;
  downloadUrl: string;
}) {
  if (read.status === "loading") {
    return (
      <ReadOnlyViewerFrame>
        <div className="relative h-full" aria-busy>
          <DelayedContentSkeleton key={document.documentId} className="absolute inset-0" />
        </div>
      </ReadOnlyViewerFrame>
    );
  }
  if (read.status === "error") {
    return (
      <ViewerError>
        <AlertCircle className="size-4" aria-hidden />
        <Trans>Couldn't load this file.</Trans>
      </ViewerError>
    );
  }
  if (!read.data) {
    return null;
  }

  const kind = previewKind(document, read.data);
  const binary = read.data.kind === "binary" ? read.data : null;

  switch (kind) {
    case "text":
    case "markdown":
      return (
        <ReadOnlyViewerFrame>
          <TextViewer
            source={
              read.data.kind === "tracked" ? { content: read.data.content } : { url: read.data.url }
            }
            name={document.name}
            markdown={kind === "markdown"}
          />
        </ReadOnlyViewerFrame>
      );
    case "image":
      return binary ? (
        <ReadOnlyViewerFrame
          footer={imageViewerFooter({
            url: downloadUrl,
            name: document.name,
          })}
        >
          <ImageViewer
            key={document.documentId}
            url={downloadUrl}
            drawUrl={binary.drawUrl}
            name={document.name}
            mimeType={binary.mimeType}
            sizeBytes={binary.sizeBytes}
            refresh={async () => {
              const fresh = await read.refetch();
              return fresh?.kind === "binary" ? fresh.drawUrl : undefined;
            }}
          />
        </ReadOnlyViewerFrame>
      ) : null;
    case "pdf":
      return binary ? (
        <ReadOnlyViewerFrame>
          <PdfViewer
            url={binary.drawUrl}
            downloadUrl={downloadUrl}
            name={document.name}
            sizeBytes={binary.sizeBytes}
          />
        </ReadOnlyViewerFrame>
      ) : null;
    case "binary":
      return binary ? (
        <ReadOnlyViewerFrame>
          <BinaryFallbackViewer
            url={downloadUrl}
            mimeType={binary.mimeType}
            name={document.name}
            sizeBytes={binary.sizeBytes}
          />
        </ReadOnlyViewerFrame>
      ) : null;
  }
}

function ViewerError({ children }: { children: React.ReactNode }) {
  return (
    <div className="grid h-full place-items-center bg-background px-6 text-center text-sm text-destructive">
      <div className="flex items-center gap-2">{children}</div>
    </div>
  );
}
