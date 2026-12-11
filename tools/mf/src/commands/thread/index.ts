import type { CommandGroup } from "../../core/command";
import { threadAnswerCommand } from "./answer";
import { threadBranchCommand } from "./branch";
import { threadCancelCommand } from "./cancel";
import { threadContextCommand } from "./context";
import { threadCreateCommand } from "./create";
import { threadEditCommand } from "./edit";
import { threadEventsCommand } from "./events";
import { threadListCommand } from "./list";
import { threadQueueHandBackCommand, threadQueueSendNowCommand } from "./queue";
import { threadSendCommand } from "./send";
import { threadStopCommand } from "./stop";
import { threadTailCommand } from "./tail";
import { threadViewCommand } from "./view";

export const threadGroup: CommandGroup = {
  name: "thread",
  summary: "Read, drive, and follow thread sessions",
  commands: [
    threadListCommand,
    threadViewCommand,
    threadContextCommand,
    threadEventsCommand,
    threadCreateCommand,
    threadSendCommand,
    threadEditCommand,
    threadBranchCommand,
    threadTailCommand,
    threadStopCommand,
    threadAnswerCommand,
    threadQueueHandBackCommand,
    threadQueueSendNowCommand,
    threadCancelCommand,
  ],
};
