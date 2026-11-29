import { type DocumentRoom, loroRoomName } from "@meridian/contracts/protocol";
import { type DocCursor, encodePoint } from "@meridian/loro-prosemirror";
import type { PresenceRelay } from "./loro-presence.js";

type Chat = {
  agentName: string | null;
  warmUntil: number | null;
  caret: { roomId: string; cursor: DocCursor } | null;
  expiry: ReturnType<typeof setTimeout> | null;
};

export type AgentPresence = ReturnType<typeof createAgentPresence>;

export function createAgentPresence(relay: Pick<PresenceRelay, "publish">) {
  const chats = new Map<string, Chat>();
  const keyOf = (threadId: string) => `agent:${threadId}`;

  const show = (threadId: string, chat: Chat) => {
    if (!chat.caret) return;
    const point = encodePoint(chat.caret.cursor);
    relay.publish(chat.caret.roomId, keyOf(threadId), {
      user: { name: chat.agentName, agent: true },
      cursor: { anchor: point, head: point },
    });
  };

  const forget = (threadId: string) => {
    const chat = chats.get(threadId);
    if (!chat) return;
    if (chat.expiry) clearTimeout(chat.expiry);
    if (chat.caret) relay.publish(chat.caret.roomId, keyOf(threadId), null);
    chats.delete(threadId);
  };

  return {
    requested(threadId: string, request: { agentName: string | null; warmUntil: number | null }) {
      const chat = chats.get(threadId);
      if (!chat) {
        chats.set(threadId, { ...request, caret: null, expiry: null });
        return;
      }
      if (chat.expiry) clearTimeout(chat.expiry);
      chat.expiry = null;
      chat.warmUntil = request.warmUntil;
      if (chat.agentName === request.agentName) return;
      chat.agentName = request.agentName;
      show(threadId, chat);
    },

    place(threadId: string, room: DocumentRoom, cursor: DocCursor | null) {
      const chat = chats.get(threadId);
      if (!chat) return;
      const roomId = loroRoomName(room);
      if (chat.caret && (chat.caret.roomId !== roomId || !cursor))
        relay.publish(chat.caret.roomId, keyOf(threadId), null);
      chat.caret = cursor && { roomId, cursor };
      show(threadId, chat);
    },

    settled(threadId: string) {
      const chat = chats.get(threadId);
      if (!chat) return;
      const left = (chat.warmUntil ?? 0) - Date.now();
      if (left <= 0) return forget(threadId);
      if (chat.expiry) clearTimeout(chat.expiry);
      chat.expiry = setTimeout(() => forget(threadId), left);
      chat.expiry.unref?.();
    },

    deleted: forget,
  };
}
