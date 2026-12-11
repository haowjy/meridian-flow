export type ImageDimensions = {
  width: number;
  height: number;
};

type MediaFacts = {
  type: "media";
  mediaType: string;
  sizeBytes: number;
  pageCount?: number;
  name: string;
  dimensions?: ImageDimensions;
  previewDimensions?: ImageDimensions;
};

export type StoredDocumentMediaPart = MediaFacts & {
  ref: { documentId: string; uri: string };
  chatCopy?: { key: string };
};

export type StoredWebMediaPart = MediaFacts & {
  ref: { kind: "web"; url: string };
  chatCopy: { key: string };
};

export type StoredMediaPart = StoredDocumentMediaPart | StoredWebMediaPart;

export function mediaRefAddress(ref: StoredMediaPart["ref"]): string {
  return "url" in ref ? ref.url : ref.uri;
}

export type StoredTextPart = { type: "text"; text: string };

export type ToolContentPart = StoredTextPart | StoredMediaPart;

export function toolContentPartText(part: ToolContentPart): string {
  return part.type === "text"
    ? part.text
    : `[${part.name}: ${part.mediaType}, ${part.sizeBytes} bytes]`;
}

export function toolContentText(parts: readonly ToolContentPart[]): string {
  return parts.map(toolContentPartText).join("\n");
}
