import type { StoredWebMediaPart } from "./tool-result-content.js";

export interface WebSearchHit {
  title: string;
  url: string;
  snippet: string;
  published?: string;
}

export type WebSearchResult =
  | { kind: "found"; query: string; results: WebSearchHit[] }
  | { kind: "unavailable" | "credits_exhausted"; message: string };

export interface WebPageSource {
  url: string;
  finalUrl: string;
  title?: string;
  readAs: "site_markdown" | "plain_text" | "main" | "whole" | "rendered";
  readAt: string;
}

export type WebFetchResult =
  | ({ kind: "page"; text: string; outline: boolean; blocks: number } & WebPageSource)
  | {
      kind: "file";
      url: string;
      finalUrl: string;
      name: string;
      mediaType: string;
      sizeBytes: number;
      pageCount?: number;
      given: "media" | "text" | "description";
      media?: StoredWebMediaPart;
      text?: string;
      outline?: boolean;
      blocks?: number;
    }
  | { kind: "refused"; reason: "robots" | "http" | "address"; message: string }
  | { kind: "unsupported"; mediaType: string; message: string }
  | {
      kind:
        | "not_given"
        | "not_found"
        | "too_large"
        | "unreachable"
        | "bot_check"
        | "no_text"
        | "aborted"
        | "invalid_selection";
      message: string;
    };
