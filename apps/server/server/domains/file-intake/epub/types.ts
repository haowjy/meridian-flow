import type { ExtractedImage } from "../docx/types.ts";

export type EpubNode =
  | {
      kind: "folder";
      title: string;
      children: EpubNode[];
    }
  | {
      kind: "chapter";
      title: string;
      markdown: string;
    };

export interface ConvertedEpub {
  title: string | null;
  nodes: EpubNode[];
  images: ExtractedImage[];
  combinedMarkdown: string;
}

export interface ConvertEpubOptions {
  imageFolder: string;
  imagePrefix?: string;
  fallbackTitle?: string;
  /** Drop images instead of extracting them. */
  textOnly?: boolean;
}
