import type { PassageQuote } from "@meridian/markup/comments";

export interface ExtractedImage {
  name: string;
  bytes: Uint8Array;
  mimeType: string;
  sha256: string;
}

export interface DocxComment {
  id: string;
  parentId: string | null;
  author: string;
  initials: string | null;
  date: string | null;
  body: string;
  resolved: boolean;
  anchors: {
    original?: PassageQuote;
    accepted?: PassageQuote;
  };
  onDeletedText: boolean;
  onInsertedText: boolean;
}

export interface TrackedChangeSummary {
  insertions: number;
  deletions: number;
  authors: string[];
}

export interface ConvertedDocx {
  markdownOriginal: string;
  markdownAccepted: string;
  hasTrackedChanges: boolean;
  trackedChangeSummary: TrackedChangeSummary;
  documentModifiedAt: string | null;
  comments: DocxComment[];
  images: ExtractedImage[];
}

export interface ConvertDocxOptions {
  imageFolder: string;
  imagePrefix?: string;
}
