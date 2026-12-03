export function writeCommandName(input: unknown) {
  if (typeof input !== "object" || input === null || Array.isArray(input)) return undefined;
  const { command } = input as { command?: unknown };
  switch (command) {
    case "create":
    case "copy":
    case "insert":
    case "replace":
    case "remove":
    case "undo":
    case "revert":
    case "move":
    case "delete":
    case "restore":
      return command;
    default:
      return undefined;
  }
}
