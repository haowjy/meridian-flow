import type { ProjectId, UserId, WorkId } from "@meridian/contracts";
import type {
  ReferenceOccurrence,
  SubmittedReference,
  UserMessageBlock,
} from "@meridian/contracts/protocol";
import type { WorkHandle } from "@meridian/contracts/works";

export type StableReferenceAuthority =
  | { kind: "project"; projectId: ProjectId }
  | { kind: "mount"; projectId: ProjectId; alias: string }
  | { kind: "user"; userId: UserId }
  | { kind: "work"; projectId: ProjectId; workId: WorkId; workHandle: WorkHandle | null }
  | { kind: "lineage"; projectId: ProjectId; rootThreadId: string; rootThreadRef: string }
  | { kind: "chat"; projectId: ProjectId; chatId: string; chatRef: string | null };

export type ReferenceNodeInput =
  | {
      kind: "document";
      documentId: Extract<ReferenceOccurrence, { kind: "document" }>["documentId"];
      uri: string;
      label: string;
      imageCapable?: boolean;
      uploadIntakeId?: string | null;
    }
  | {
      kind: "folder";
      folderId: Extract<ReferenceOccurrence, { kind: "folder" }>["folderId"];
      uri: string;
      label: string;
    };

export type ParsedReferenceNode =
  | {
      kind: "document";
      documentId: Extract<ReferenceOccurrence, { kind: "document" }>["documentId"];
      uri: string;
      label: string;
      imageCapable: boolean;
      uploadIntakeId: string | null;
    }
  | {
      kind: "folder";
      folderId: Extract<ReferenceOccurrence, { kind: "folder" }>["folderId"];
      uri: string;
      label: string;
    };

export type MessageSkill = { slug: string; name: string; description: string };

export type MessageMark = {
  type: string;
  attrs?: Record<string, unknown>;
};

export type MessageDoc = {
  type?: string;
  attrs?: Record<string, unknown>;
  marks?: readonly MessageMark[];
  text?: string;
  content?: readonly MessageDoc[];
};

export type MessageReferenceAttrs = {
  href: string;
  ref: string | null;
  title: string | null;
  label: string;
  imageCapable?: boolean;
  uploadIntakeId?: string | null;
};

export type MessageSkillNode = {
  type: "composerSkill";
  attrs: MessageSkill;
};
export type MessageReferenceNode = {
  type: "reference";
  attrs: MessageReferenceAttrs;
};
export type MessageTextNode = { type: "text"; text: string };
export type MessageHardBreakNode = { type: "hard_break" };
export type MessageInlineNode =
  | MessageSkillNode
  | MessageReferenceNode
  | MessageTextNode
  | MessageHardBreakNode;
export type MessageParagraphNode = { type: "paragraph"; content?: readonly MessageInlineNode[] };
export type BuiltMessageDoc = { type: "doc"; content: readonly MessageParagraphNode[] };

export type SerializedMessage = {
  text: string;
  blocks: readonly UserMessageBlock[];
  references: readonly SubmittedReference[];
  activatedSkillSlugs: readonly string[];
};
