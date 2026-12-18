import { t } from "@lingui/core/macro";

export function toolLabel(toolKey: string): string | null {
  switch (toolKey) {
    case "*":
      return t`Everything else`;
    case "read":
      return t`Read files`;
    case "write":
      return t`Write files`;
    case "edit":
      return t`Edit files`;
    case "move":
      return t`Move files`;
    case "delete":
      return t`Delete files`;
    case "undo":
      return t`Undo file changes`;
    case "comment":
      return t`Comment on documents`;
    case "save_agents":
      return t`Save Agent files`;
    case "work":
      return t`Open and switch Works`;
    case "ls":
      return t`List files`;
    case "grep":
      return t`Search files`;
    case "skill":
      return t`Invoke skills`;
    case "ask_user":
      return t`Ask the author a question`;
    case "agent":
    case "spawn":
      return t`Call other Agents`;
    case "thread_message":
      return t`Message another chat`;
    case "thread_report":
      return t`Read a chat report`;
    case "thread_ls":
      return t`List chats`;
    case "thread_search":
      return t`Search chats`;
    case "thread_history":
      return t`Read chat history`;
    case "return_result":
      return t`Return a result`;
    case "mcp":
      return t`Use your connected services`;
    case "mcp_describe":
      return t`Inspect connected services`;
    case "mcp_call":
      return t`Call a connected service`;
    case "mcp_run":
      return t`Run a connected service script`;
    case "web":
      return t`Search and fetch the web`;
    case "web_search":
      return t`Search the web`;
    case "web_fetch":
      return t`Fetch a web page`;
    case "bash":
    case "bash_task":
      return t`Run shell commands`;
    default:
      return null;
  }
}
