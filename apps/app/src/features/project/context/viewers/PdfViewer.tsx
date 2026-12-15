import { useState } from "react";
import { BinaryFallbackViewer } from "./BinaryFallbackViewer";

export type PdfViewerProps = {
  url?: string;
  downloadUrl: string;
  name: string;
  sizeBytes: number | null;
};

export function PdfViewer({ url, downloadUrl, name, sizeBytes }: PdfViewerProps) {
  const [failedUrl, setFailedUrl] = useState<string | null>(null);
  const fallback = (
    <BinaryFallbackViewer
      url={downloadUrl}
      mimeType="application/pdf"
      name={name}
      sizeBytes={sizeBytes}
    />
  );

  if (!url || failedUrl === url) {
    return fallback;
  }

  return (
    <object
      data={url}
      type="application/pdf"
      aria-label={name}
      onError={() => setFailedUrl(url)}
      className="h-full w-full"
    >
      {fallback}
    </object>
  );
}
