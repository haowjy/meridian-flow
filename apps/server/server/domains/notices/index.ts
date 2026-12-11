export type NoticeScope = { kind: "thread"; threadId: string };

type NoticeFields = {
  scope: NoticeScope;
  message: string;
  data: Record<string, unknown>;
};

export type NoticeInput = { kind: "undo" } & NoticeFields;

export type Notice = NoticeFields & {
  kind: string;
  id: number;
  createdAt: Date;
};

export interface NoticePort {
  record(input: NoticeInput): Promise<void>;
  peek(threadId: string): Promise<Notice[]>;
  consume(ids: readonly number[]): Promise<void>;
}

export { createDrizzleNoticePort } from "./adapters/drizzle-notice-port.js";
