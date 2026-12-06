export { asVitestGlob } from "../../tools/ci/vitest-shared";

export const mockedAppTests = [
  "src/client/chat-submissions/deleted-chat.test.ts",
  "src/client/chat-submissions/owner.test.ts",
  "src/client/stores/thread-store/thread-store.account-epoch.test.tsx",
  "src/features/chat/send-project-chat.test.ts",
  "src/features/editor/EditorView.lifetime.test.tsx",
  "src/features/links/project-link-resolver.test.ts",
  "src/features/project/context/entry-drag/selection.test.tsx",
  "src/features/project/context/tree-drop/tree-drop.test.tsx",
];
