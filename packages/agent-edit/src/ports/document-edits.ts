import type { ReadCommand, WriteCommand, WriteContext, WriteStatus } from "../tool/types.js";

export type ModelInverseCommand = Extract<WriteCommand, { command: "undo" | "revert" }>;

export interface DocumentEditRequest<C extends WriteContext = WriteContext> {
  documentId: string;
  threadId: string;
  context: C;
}

export type DocumentEditResult =
  | { status: Exclude<WriteStatus, "success">; message: string }
  | {
      status: "success";
      message: string;
      writeId?: string;
      updates?: readonly Uint8Array[];
    };

export interface DocumentEdits<C extends WriteContext = WriteContext> {
  read(request: DocumentEditRequest<C> & { command: ReadCommand }): Promise<DocumentEditResult>;
  execute(
    request: DocumentEditRequest<C> & { command: ModelInverseCommand },
  ): Promise<DocumentEditResult>;
}
