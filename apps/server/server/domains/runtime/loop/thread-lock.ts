import type { ThreadId } from "@meridian/contracts/runtime";

export interface ThreadLock {
  withThreadLock<T>(
    threadId: ThreadId,
    operation: () => Promise<T>,
    options?: {
      label: string;
      projectId?: string;
    },
  ): Promise<T>;
}
