import { BinaryFallbackViewer } from "./BinaryFallbackViewer";

export type PdfViewerProps = {
  url?: string;
  downloadUrl: string;
  name: string;
  sizeBytes: number | null;
};

export function PdfViewer({ url, downloadUrl, name, sizeBytes }: PdfViewerProps) {
  const fallback = (
    <BinaryFallbackViewer
      url={downloadUrl}
      mimeType="application/pdf"
      name={name}
      sizeBytes={sizeBytes}
    />
  );
  if (!url) return fallback;
  return (
    <object data={url} type="application/pdf" aria-label={name} className="h-full w-full">
      {fallback}
    </object>
  );
}
