import { ChatFilesMenu } from "@/features/chat/ChatFilesMenu";
import { SubagentHeader } from "@/features/chat/SubagentHeader";
import { ThreadVisibilityToggle } from "@/features/chat/ThreadVisibilityToggle";
import { useThreadActivity } from "@/features/chat/useThreadActivity";
import { useChatNavigation } from "./routing/chat-navigation";
import type { OpenContextRoute } from "./routing/ProjectNavigationContext";
import { MainHeader } from "./shell/MainHeader";
import type { PaneHeaderRailToggle } from "./shell/PaneHeader";

export type ChatPaneControllerProps = {
  projectId: string;
  threadId: string;
  open: OpenContextRoute;
  sidebarToggle: PaneHeaderRailToggle;
  contextToggle: PaneHeaderRailToggle;
};

export function ChatPaneController({
  projectId,
  threadId,
  open,
  sidebarToggle,
  contextToggle,
}: ChatPaneControllerProps) {
  const chat = useChatNavigation();
  const activity = useThreadActivity({
    threadId,
    seed: null,
  });
  return (
    <MainHeader
      projectId={projectId}
      open={open}
      kind="chat"
      mainTab={{ kind: "chat", chatId: threadId }}
      onShowRecents={() => void chat.openChatHome()}
      sidebarToggle={sidebarToggle}
      sideToggle={contextToggle}
      actions={
        <>
          <ThreadVisibilityToggle projectId={projectId} threadId={threadId} />
          <ChatFilesMenu projectId={projectId} threadId={threadId} />
          <SubagentHeader threadId={threadId} nodes={activity.activity.children} />
        </>
      }
    />
  );
}
