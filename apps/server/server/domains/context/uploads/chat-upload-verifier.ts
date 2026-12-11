import type { ThreadId } from "@meridian/contracts/runtime";
import type { TopPrimaryChatResolver } from "../../threads/index.js";
import type { UploadIdentityPort } from "./upload-identity.js";

export function createChatUploadVerifier(deps: {
  identities: Pick<UploadIdentityPort, "lookupUpload">;
  chats: TopPrimaryChatResolver;
}) {
  return async function isOwnedChatUpload(documentId: string, threadId: string): Promise<boolean> {
    const identity = await deps.identities.lookupUpload(documentId);
    if (!identity) return false;
    const chat = await deps.chats.resolveTopPrimaryChat(threadId as ThreadId);
    return chat !== null && identity.ownerChatId === chat.chatId;
  };
}
