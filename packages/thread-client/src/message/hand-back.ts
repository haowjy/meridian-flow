import { type ProjectId, parseToolAddress, type UserId, type WorkId } from "@meridian/contracts";
import type { UserMessageBlock } from "@meridian/contracts/protocol";
import {
  classifyFiletype,
  DEFAULT_FILETYPE,
  filetypeForExtension,
} from "@meridian/contracts/protocol";
import { parseRequestId } from "@meridian/contracts/request-id";
import type { HandBackResult } from "@meridian/contracts/threads";
import type { WorkHandle } from "@meridian/contracts/works";
import { referenceNode } from "./occurrences";
import type { BuiltMessageDoc, MessageDoc, MessageInlineNode, MessageParagraphNode } from "./types";

export type ResolveReference = (target: { documentId: string; uri: string }) => boolean;

export type ChatReferenceScope = {
  projectId: ProjectId;
  userId: UserId;
  work: { id: WorkId; handle: WorkHandle | null };
  rootThreadId: string;
  rootThreadRef: string | null;
  chatId: string;
  chatRef: string | null;
};

export function chatReferenceResolver(scope: ChatReferenceScope): ResolveReference {
  return ({ uri }) => {
    const parsed = parseToolAddress(uri);
    // A handed-back chip names a recorded tree entry, not a new tool path.
    if (
      !parsed ||
      parsed.normalized !== uri ||
      parsed.path.split("/").some((part) => part.startsWith("@"))
    )
      return false;
    const name = parsed.path.split("/").at(-1) ?? "";
    const fileType = name.includes(".")
      ? filetypeForExtension(name.slice(name.lastIndexOf(".") + 1))
      : DEFAULT_FILETYPE;
    if (!fileType || classifyFiletype(fileType).kind === "unknown") return false;
    const { mount } = parsed;
    if (mount.kind === "space" || mount.kind === "home") return true;
    if (mount.kind === "mount") return false;
    if (mount.kind === "uploads") return Boolean(mount.chatRef && scope.chatRef === mount.chatRef);
    if (mount.owner?.kind === "work") return mount.owner.workHandle === scope.work.handle;
    return mount.owner?.kind === "chat" && mount.owner.chatRef === scope.rootThreadRef;
  };
}

function spelledLabel(text: string): string {
  if (!text.startsWith("[")) return text;
  let label = "";
  for (let index = 1; index < text.length; index += 1) {
    const character = text[index] as string;
    if (character === "\\" && index + 1 < text.length) {
      index += 1;
      label += text[index];
    } else if (character === "]") return label;
    else label += character;
  }
  return text;
}

function uriName(uri: string): string {
  const last = uri.split(/[?#]/)[0]?.split("/").filter(Boolean).at(-1);
  return last || uri;
}

function paragraphsOf(
  blocks: readonly UserMessageBlock[],
  resolve: ResolveReference,
): MessageParagraphNode[] {
  const paragraphs: MessageInlineNode[][] = [[]];
  const inline = (node: MessageInlineNode) => paragraphs.at(-1)?.push(node);
  for (let index = 0; index < blocks.length; index += 1) {
    const block = blocks[index] as UserMessageBlock;
    if (block.type === "text") {
      block.text.split("\n").forEach((line, lineIndex) => {
        if (lineIndex) paragraphs.push([]);
        if (line) inline({ type: "text", text: line });
      });
    } else if (block.type === "skill") {
      inline({
        type: "composerSkill",
        attrs: { slug: block.slug, name: block.name, description: block.description },
      });
    } else if (block.type === "reference") {
      if (block.kind === "folder") {
        inline(
          parseRequestId(block.folderId)
            ? referenceNode({
                kind: "folder",
                folderId: block.folderId,
                uri: block.uri,
                label: spelledLabel(block.text),
              })
            : textOf(block.text),
        );
        continue;
      }
      const next = blocks[index + 1];
      const hasImage =
        next?.type === "image" && next.documentId === block.documentId && next.uri === block.uri;
      if (hasImage) index += 1;
      inline(chip(block, resolve, spelledLabel(block.text), hasImage) ?? textOf(block.text));
    } else {
      inline(chip(block, resolve, uriName(block.uri), true) ?? textOf(block.uri));
    }
  }
  return paragraphs.map((content) =>
    content.length ? { type: "paragraph", content } : { type: "paragraph" },
  );
}

const textOf = (text: string): MessageInlineNode => ({ type: "text", text });

function chip(
  target: { documentId: string; uri: string },
  resolve: ResolveReference,
  label: string,
  hasImage: boolean,
): MessageInlineNode | null {
  if (!parseRequestId(target.documentId)) return null;
  if (!resolve(target)) return null;
  return referenceNode({
    kind: "document",
    documentId: target.documentId,
    uri: target.uri,
    label,
    imageCapable: hasImage,
    uploadIntakeId: null,
  });
}

export function composerDocFromHandedBack(
  handedBack: HandBackResult["handedBack"],
  resolve: ResolveReference,
): BuiltMessageDoc {
  const content: MessageParagraphNode[] = [];
  handedBack.forEach((message, index) => {
    if (index) content.push({ type: "paragraph" });
    content.push(...paragraphsOf(message.blocks, resolve));
  });
  return { type: "doc", content: content.length ? content : [{ type: "paragraph" }] };
}

function hasContent(node: MessageDoc): boolean {
  if (node.type === "text") return !!node.text;
  if (node.type === "composerSkill" || node.type === "reference" || node.type === "hard_break")
    return true;
  return (node.content ?? []).some(hasContent);
}

export function prependMessageDoc(returned: MessageDoc, current: MessageDoc | null): MessageDoc {
  const above = returned.content ?? [];
  if (!current || !hasContent(current)) return { type: "doc", content: above };
  return { type: "doc", content: [...above, { type: "paragraph" }, ...(current.content ?? [])] };
}
