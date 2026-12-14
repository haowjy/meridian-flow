import { Trans } from "@lingui/react/macro";
import type { ReactNode } from "react";

import { FileCard } from "@/components/app/FileCard";
import { useSignedImage } from "@/lib/use-signed-image";

export type ImageViewerProps = {
  url: string;
  drawUrl?: string;
  name: string;
  mimeType: string;
  sizeBytes: number | null;
  refresh: () => Promise<string | undefined>;
};

export type ImageViewerFooterProps = {
  url: string;
  name: string;
};

export function ImageViewer({
  url,
  drawUrl,
  name,
  mimeType,
  sizeBytes,
  refresh,
}: ImageViewerProps) {
  const image = useSignedImage(drawUrl, refresh);
  return (
    <div className="grid h-full min-h-0 place-items-center overflow-auto p-4 md:p-6">
      {!image.src ? (
        <FileCard name={name} mimeType={mimeType} sizeBytes={sizeBytes} url={url} />
      ) : (
        <img
          src={image.src}
          alt={name}
          onLoad={image.onLoad}
          onError={image.onError}
          className="max-h-full max-w-full rounded-md border border-border bg-background object-contain shadow-float"
        />
      )}
    </div>
  );
}

export function imageViewerFooter({ url, name }: ImageViewerFooterProps): ReactNode {
  return (
    <>
      <span>
        <Trans>Read-only preview</Trans>
      </span>
      <a
        href={url}
        target="_blank"
        rel="noreferrer"
        className="text-button text-xs"
        download={name}
      >
        <Trans>Open original</Trans>
      </a>
    </>
  );
}
