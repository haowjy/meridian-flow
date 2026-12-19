import type { ProjectId, UserId } from "@meridian/contracts/runtime";
import { mediaRefAddress, type ToolContentPart } from "@meridian/contracts/threads";
import { inlineMediaBytes } from "@meridian-flow/runtime/gateway";
import type { CallToolResult } from "@modelcontextprotocol/server";
import {
  describeMedia,
  INLINE_MEDIA_BYTES,
  type LinkWindow,
  MediaResolutionError,
  type MediaResolverPort,
  type ResolvedMedia,
} from "../../domains/runtime/index.js";

const BYTES_ONLY_WINDOW: LinkWindow = { startMs: 0, lengthSeconds: 0 };

export type McpContentBlock = CallToolResult["content"][number];

function selectInlineVariant(
  resolved: ResolvedMedia,
): { variant: "preview" | "original"; mimeType: string } | null {
  const fits = (sizeBytes: number) =>
    Number.isFinite(sizeBytes) &&
    sizeBytes >= 0 &&
    inlineMediaBytes(sizeBytes) <= INLINE_MEDIA_BYTES;
  if (resolved.preview && fits(resolved.preview.sizeBytes)) {
    return { variant: "preview", mimeType: resolved.preview.mediaType };
  }
  if (fits(resolved.sizeBytes)) {
    return { variant: "original", mimeType: resolved.mediaType };
  }
  return null;
}

export function createMcpMediaBlockConverter(mediaResolver: MediaResolverPort) {
  return async function toMcpContentBlock(
    part: ToolContentPart,
    target: { projectId: ProjectId; threadId: string; userId: UserId },
  ): Promise<McpContentBlock> {
    if (part.type !== "media") return { type: "text", text: part.text };
    const unavailable = (reason: string): McpContentBlock => ({
      type: "text",
      text: describeMedia(part, reason),
    });
    try {
      const resolved = await mediaResolver.resolve(
        { projectId: target.projectId, threadId: target.threadId, actorUserId: target.userId },
        part,
        BYTES_ONLY_WINDOW,
      );
      if (!resolved) return unavailable("No longer available.");
      const chosen = selectInlineVariant(resolved);
      if (!chosen) return unavailable("Exceeds the inline MCP size limit.");
      const source = await resolved.source(chosen.variant, "bytes");
      if (!source || !("data" in source)) return unavailable("No longer available.");
      const mimeLower = chosen.mimeType.toLowerCase();
      if (mimeLower.startsWith("image/")) {
        return { type: "image", data: source.data, mimeType: chosen.mimeType };
      }
      if (mimeLower.startsWith("audio/")) {
        return { type: "audio", data: source.data, mimeType: chosen.mimeType };
      }
      return {
        type: "resource",
        resource: {
          uri: mediaRefAddress(part.ref),
          mimeType: chosen.mimeType,
          blob: source.data,
        },
      };
    } catch (error) {
      if (error instanceof MediaResolutionError) {
        return unavailable("Could not read media from storage.");
      }
      throw error;
    }
  };
}
