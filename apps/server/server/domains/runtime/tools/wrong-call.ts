import type { ToolWrongCallKind } from "@meridian/contracts/observability";
import type { Tool } from "@meridian-flow/runtime/gateway";
import { type EventSink, emitEvent } from "../../observability/index.js";
import type { ToolCallInput, ToolModelRoute, WrongCallAttempt } from "./types.js";

const aliases = new Map([
  ["read_file", "read"],
  ["replace", "edit"],
  ["apply_patch", "edit"],
  ["str_replace", "edit"],
  ["edit_file", "edit"],
  ["glob", "ls"],
  ["find", "ls"],
  ["grep_search", "grep"],
  ["create_file", "write"],
  ["move_file", "move"],
  ["rename_file", "move"],
  ["delete_file", "delete"],
  ["remove_file", "delete"],
  ["undo_edit", "undo"],
  ["shell", "bash"],
  ["bash", "bash"],
  ["run_shell_command", "bash"],
]);

export function teachToolName(
  reason: string,
  name: string,
  advertised: readonly Tool[],
  connectionRefusal = false,
): string {
  const names = advertised.map((tool) => tool.name);
  const alias = aliases.get(name);
  const hint = connectionRefusal
    ? undefined
    : alias && names.includes(alias)
      ? `Use "${alias}" instead.`
      : alias === "bash"
        ? "There is no shell here."
        : undefined;
  return [
    reason,
    hint,
    names.length ? `Advertised tools: ${names.join(", ")}.` : "No tools are advertised.",
  ]
    .filter(Boolean)
    .join(" ");
}

const identifier = /^[-a-zA-Z0-9_]{1,128}$/;
const callPath = /^[-a-zA-Z0-9_./]{1,128}$/;

export function emitWrongCall(
  sink: EventSink,
  where: { route: ToolModelRoute | undefined; threadId: string; turnId: string },
  call: Pick<ToolCallInput, "name" | "arguments">,
  errorKind: ToolWrongCallKind,
  attempted?: WrongCallAttempt,
): void {
  emitEvent(sink, {
    level: "info",
    source: "runtime.tool",
    name: "tool.wrong_call",
    correlation: { threadId: where.threadId, turnId: where.turnId },
    payload: {
      model: where.route?.model ?? null,
      provider: where.route?.provider ?? null,
      toolName: identifier.test(call.name) ? call.name : "invalid-name",
      errorKind,
      ...(attempted && {
        attemptedCall: callPath.test(attempted.name) ? attempted.name : "invalid-name",
      }),
      providedKeys: Object.keys((attempted ?? call).arguments).filter((key) =>
        identifier.test(key),
      ),
    },
  });
}
