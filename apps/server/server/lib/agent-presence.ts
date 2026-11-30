import { type DocumentRoom, loroRoomName } from "@meridian/contracts/protocol";
import { type DocCursor, encodePoint } from "@meridian/loro-prosemirror";
import type { PresenceRelay } from "./loro-presence.js";

const CARET_INACTIVITY_MS = 5 * 60_000;

type Chat = {
  agentName: string | null;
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
    requested(threadId: string, request: { agentName: string | null }) {
      const chat = chats.get(threadId);
      if (!chat) {
        chats.set(threadId, { agentName: request.agentName, caret: null, expiry: null });
        return;
      }
      if (chat.expiry) clearTimeout(chat.expiry);
      chat.expiry = null;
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
      if (!chat.caret) return forget(threadId);
      if (chat.expiry) clearTimeout(chat.expiry);
      chat.expiry = setTimeout(() => forget(threadId), CARET_INACTIVITY_MS);
      chat.expiry.unref?.();
    },

    deleted: forget,

    dispose() {
      for (const chat of chats.values()) {
        if (chat.expiry) clearTimeout(chat.expiry);
      }
      chats.clear();
    },
  };
}
