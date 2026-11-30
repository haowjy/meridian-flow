import type { EditCore, WriteContext } from "@meridian/agent-edit/integration";
import type { FileGrant } from "../../file-policy/index.js";

export type AgentCallContext = WriteContext & { grant: FileGrant };

export type RoutedWriteContext = AgentCallContext & { grant: FileGrant<"edit"> };

export type RoutedReadContext = AgentCallContext & { liveVersion?: boolean };

export type AgentEditCore = Pick<EditCore<AgentCallContext>, "read" | "write">;
