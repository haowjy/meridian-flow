import { expect, it } from "vitest";
import { createChatUploadVerifier } from "./chat-upload-verifier.js";

it("admits only the sending thread's top chat as the upload's owner", async () => {
  const isOwned = createChatUploadVerifier({
    identities: {
      lookupUpload: async () => ({ intakeId: "intake", ownerChatId: "chat-a" }) as never,
    },
    chats: {
      resolveTopPrimaryChat: async (threadId) =>
        ({ chatId: threadId === "subagent-of-a" ? "chat-a" : threadId, chatRef: "c1" }) as never,
    },
  });
  expect(await isOwned("document", "chat-a")).toBe(true);
  expect(await isOwned("document", "subagent-of-a")).toBe(true);
  expect(await isOwned("document", "chat-b")).toBe(false);
});
