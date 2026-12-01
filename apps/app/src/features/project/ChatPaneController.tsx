import { t } from "@lingui/core/macro";
import { MessageSquare } from "lucide-react";
import { ChatFilesMenu } from "@/features/chat/ChatFilesMenu";
import { SubagentHeader } from "@/features/chat/SubagentHeader";
import { useThreadActivity } from "@/features/chat/useThreadActivity";
import { useChatNavigation } from "./routing/chat-navigation";
import type { OpenContextRoute } from "./routing/ProjectNavigationContext";
import { MainHeader } from "./shell/MainHeader";
import { UntabbedChip, useMainTabCommands } from "./shell/MainTabStrip";
import type { PaneHeaderRailToggle } from "./shell/PaneHeader";

export type ChatPaneControllerProps = {
  projectId: string;
  threadId: string | null;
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
  const tabCommands = useMainTabCommands({
    projectId,
    kind: "chat",
    open,
    mainKey: threadId ? `chat:${threadId}` : null,
  });
  const activity = useThreadActivity({
    threadId: threadId ?? "",
    seed: null,
  });
  return (
    <MainHeader
      projectId={projectId}
      open={open}
      kind="chat"
      mainTab={threadId ? { kind: "chat", chatId: threadId } : undefined}
      current={
        threadId === null ? (
          <UntabbedChip icon={MessageSquare} name={t`New chat`} onClose={tabCommands.closeMain} />
        ) : undefined
      }
      keepMain={threadId === null}
      onNew={() => void chat.openNewChat()}
      onShowRecents={() => void chat.openChatRecents()}
      sidebarToggle={sidebarToggle}
      sideToggle={contextToggle}
      actions={
        threadId ? (
          <>
            <ChatFilesMenu projectId={projectId} threadId={threadId} />
            <SubagentHeader threadId={threadId} nodes={activity.activity.children} />
          </>
        ) : null
      }
    />
  );
}
