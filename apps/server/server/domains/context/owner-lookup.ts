import { formatAddress, parseToolAddress } from "@meridian/contracts/address";
import {
  classifyHandleToken,
  decodeWorkHandle,
  formatHandleLabel,
  parseModelHandle,
  UNTITLED_CHAT_LABEL,
  type WorkHandle,
} from "@meridian/contracts/handles";
import type { WorkLifecycleState } from "@meridian/contracts/works";
import { slugify } from "../../shared/slugify.js";
import type { ScratchLineages } from "../tree/index.js";
import type { ChatUploadsOwners } from "./chat-uploads-owners.js";

export interface ChatFileAddresses {
  uploads: string;
  scratch: string;
}

export interface WorkOwner {
  handle: WorkHandle;
  name: string;
  state: WorkLifecycleState;
}

export interface OwnerRow {
  uri: string;
  label: string;
  archived?: boolean;
}

export type OwnerReceiptNote = { notice: string } | { owner: string };

export function unknownWorkMessage(handle: string): string {
  return `Unknown Work ${handle}.`;
}

export type WorkReference = { ok: true; work: WorkOwner } | { ok: false; message: string };

export interface OwnerLookup {
  chat(projectId: string, ref: string): Promise<ChatFileAddresses | null>;
  unknownWork(projectId: string, handle: string): Promise<string>;
  workReference(projectId: string, ref: string): Promise<WorkReference>;
  notice(projectId: string, requestedPath: string): Promise<OwnerReceiptNote | null>;
  workOwners(projectId: string): Promise<OwnerRow[]>;
  chatOwners(projectId: string): Promise<OwnerRow[]>;
}

export interface OwnerLookupDeps {
  chats: ChatUploadsOwners;
  lineages: ScratchLineages;
  namedWorkHandle(threadId: string): Promise<string | null>;
  workByHandle(projectId: string, handle: string): Promise<WorkOwner | null>;
  worksNamed(projectId: string, name: string): Promise<WorkOwner[]>;
  listWorks(projectId: string): Promise<WorkOwner[]>;
  listChats(projectId: string): Promise<{ chatRef: string; title: string | null }[]>;
}

function workNameKey(name: string): string {
  return slugify(name);
}

export const NAMED_WORK_CANDIDATES = 5;

export function worksNamedLike<T extends { name: string; state?: WorkLifecycleState }>(
  works: readonly T[],
  name: string,
): T[] {
  const live = works.filter((work) => work.state !== "deleted");
  const exact = live.filter((work) => work.name.toLowerCase() === name.trim().toLowerCase());
  if (exact.length > 0) return exact;
  const key = workNameKey(name);
  return key ? live.filter((work) => workNameKey(work.name) === key) : [];
}

function chatScratch(chatRef: string): string {
  return formatAddress({ mount: { kind: "scratch", owner: { kind: "chat", chatRef } }, path: "" });
}

function workScratch(workHandle: WorkHandle): string {
  return formatAddress({
    mount: { kind: "scratch", owner: { kind: "work", workHandle } },
    path: "",
  });
}

export function createOwnerLookup(deps: OwnerLookupDeps): OwnerLookup {
  async function chat(projectId: string, ref: string): Promise<ChatFileAddresses | null> {
    const owner = await deps.chats.byRef(projectId, ref);
    if (!owner?.live) return null;
    const workHandle = decodeWorkHandle(await deps.namedWorkHandle(owner.chatId));
    const lineage = workHandle ? null : await deps.lineages.rootForThreadRef(projectId, ref);
    const scratch = workHandle
      ? workScratch(workHandle)
      : lineage && chatScratch(lineage.rootThreadRef);
    if (!scratch) return null;
    return {
      uploads: formatAddress({ mount: { kind: "uploads", chatRef: owner.chatRef }, path: "" }),
      scratch,
    };
  }
  async function workNamed(projectId: string, name: string): Promise<WorkOwner | null> {
    const matches = worksNamedLike(await deps.worksNamed(projectId, name), name);
    return matches.length === 1 ? (matches[0] ?? null) : null;
  }

  async function sharedName(projectId: string, name: string): Promise<string | null> {
    const candidates = await deps.worksNamed(projectId, name);
    const matches = worksNamedLike(candidates, name);
    if (matches.length < 2) return null;
    const handles = matches.map((work) => formatHandleLabel(work.handle, work.name)).join(", ");
    const count =
      candidates.length >= NAMED_WORK_CANDIDATES
        ? `${NAMED_WORK_CANDIDATES} or more`
        : String(matches.length);
    return `"${name}" names ${count} Works: ${handles}.`;
  }

  async function unknownWork(projectId: string, handle: string): Promise<string> {
    const owner = await deps.workByHandle(projectId, handle);
    if (owner?.state !== "deleted") return unknownWorkMessage(handle);
    return `Work ${handle} was deleted.`;
  }

  async function notice(
    projectId: string,
    requestedPath: string,
  ): Promise<OwnerReceiptNote | null> {
    const requested = parseToolAddress(requestedPath.replace(/#.*$/, ""));
    if (!requested) return null;
    const { mount, path } = requested;
    if (mount.kind === "uploads" && mount.chatRef) {
      const owner = await deps.chats.byRef(projectId, mount.chatRef);
      return owner?.live
        ? { owner: formatHandleLabel("chat", owner.title, UNTITLED_CHAT_LABEL) }
        : null;
    }
    if (mount.kind !== "scratch") return null;
    if (mount.owner?.kind === "work") {
      const work = await deps.workByHandle(projectId, mount.owner.workHandle);
      return work && work.state !== "deleted"
        ? { owner: formatHandleLabel("Work", work.name) }
        : null;
    }
    if (mount.owner?.kind === "chat") {
      const chat = await deps.chats.byRef(projectId, mount.owner.chatRef);
      return chat?.live
        ? { owner: formatHandleLabel("chat", chat.title, UNTITLED_CHAT_LABEL) }
        : null;
    }

    const first = classifyHandleToken(path.split("/")[0] ?? "");
    if (first.kind !== "handle") return null;
    const { handle, kind } = first.handle;
    if (kind === "work") {
      const work = await deps.workByHandle(projectId, handle);
      if (!work || work.state === "deleted") return null;
      return {
        notice: `${handle} is a folder in this chat's notes. ${formatHandleLabel("Work", work.name)}: ${workScratch(work.handle)}/…`,
      };
    }
    if (kind === "chat") {
      const files = await chat(projectId, handle);
      if (!files) return null;
      return {
        notice: `${handle} is a folder in this chat's notes. Chat ${handle}'s notes: ${files.scratch}/…`,
      };
    }
    return null;
  }

  return {
    chat,
    unknownWork,
    async workReference(projectId, ref) {
      const normalized = parseModelHandle(ref);
      const handle = normalized?.kind === "work" ? normalized.handle : ref;
      const work = await deps.workByHandle(projectId, handle);
      if (work) return { ok: true, work };
      const named = await workNamed(projectId, ref);
      return {
        ok: false,
        message: named
          ? `"${named.name}" is ${named.handle}.`
          : ((await sharedName(projectId, ref)) ?? unknownWorkMessage(ref)),
      };
    },
    notice,
    async workOwners(projectId) {
      return (await deps.listWorks(projectId)).map((work) => ({
        uri: workScratch(work.handle),
        label: work.name,
        ...(work.state === "archived" ? { archived: true } : {}),
      }));
    },
    async chatOwners(projectId) {
      return (await deps.listChats(projectId)).flatMap(({ chatRef, title }) => {
        const label = title?.trim() ? title : UNTITLED_CHAT_LABEL;
        return [
          { uri: chatScratch(chatRef), label },
          {
            uri: formatAddress({ mount: { kind: "uploads", chatRef }, path: "" }),
            label,
          },
        ];
      });
    },
  };
}

export interface ProjectOwners {
  unknownWork(handle: string): Promise<string>;
  workOwners(): Promise<OwnerRow[]>;
  chatOwners(): Promise<OwnerRow[]>;
}

export function bindOwners(lookup: OwnerLookup, projectId: string): ProjectOwners {
  return {
    unknownWork: (handle) => lookup.unknownWork(projectId, handle),
    workOwners: () => lookup.workOwners(projectId),
    chatOwners: () => lookup.chatOwners(projectId),
  };
}

export const emptyOwnerLookup: OwnerLookup = {
  chat: async () => null,
  unknownWork: async (_projectId, handle) => unknownWorkMessage(handle),
  workReference: async (_projectId, ref) => ({ ok: false, message: unknownWorkMessage(ref) }),
  notice: async () => null,
  workOwners: async () => [],
  chatOwners: async () => [],
};
