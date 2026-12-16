import { t } from "@lingui/core/macro";

import { ChatThreadTitle } from "@/features/chat/ChatThreadTitle";
import { MobileBreadcrumb } from "./MobileBreadcrumb";

export function ChatBreadcrumb({ projectId, threadId }: { projectId: string; threadId: string }) {
  const current = (
    <ChatThreadTitle projectId={projectId} threadId={threadId} failureClassName="inset-x-2" />
  );
  return <MobileBreadcrumb segments={[{ label: t`Chat`, current }]} />;
}
