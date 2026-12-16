import type { BashPolicy } from "@meridian/contracts/agents";
import { matchToolPattern } from "@meridian-flow/mars-schema";
import { parse, type SimpleCommandNode, type WordNode } from "just-bash";

const wrappers = new Set(["env", "command", "exec", "nohup", "time"]);
const assignment = /^[A-Za-z_][A-Za-z0-9_]*=/;
const maxShellDepth = 3;

function wordText(parts: WordNode["parts"], literalOnly = false): string | undefined {
  let text = "";
  for (const part of parts) {
    switch (part.type) {
      case "Literal":
      case "SingleQuoted":
      case "Escaped":
        text += part.value;
        break;
      case "DoubleQuoted": {
        const inner = wordText(part.parts, literalOnly);
        if (inner === undefined) return undefined;
        text += inner;
        break;
      }
      default:
        if (literalOnly) return undefined;
        text +=
          part.type === "Glob"
            ? part.pattern
            : part.type === "ParameterExpansion"
              ? `$${part.parameter}`
              : `<${part.type}>`;
    }
  }
  return text;
}

function* commandForms(node: SimpleCommandNode, depth: number): Generator<string> {
  if (!node.name) return;
  const words = [node.name, ...node.args];
  const text = words.map((word) => wordText(word.parts));
  let index = 0;
  for (;;) {
    const command = text[index];
    if (command === undefined) return;
    yield text.slice(index).join(" ");
    if (!wrappers.has(command)) break;
    index++;
    if (text[index] === "--") index++;
    if (command === "env") {
      while (assignment.test(text[index] ?? "")) index++;
    }
  }

  const shell = text[index];
  const script = words[index + 2];
  if (
    depth < maxShellDepth &&
    (shell === "sh" || shell === "bash") &&
    text[index + 1] === "-c" &&
    script
  ) {
    const inner = wordText(script.parts, true);
    if (inner !== undefined) yield* simpleCommands(inner, depth + 1);
  }
}

function* simpleCommands(command: string, depth = 0): Generator<string> {
  let ast: ReturnType<typeof parse>;
  try {
    ast = parse(command);
  } catch {
    yield command.trim();
    return;
  }

  // Substitutions can be nested in words, assignments, redirections, and control flow.
  const pending: unknown[] = [ast];
  while (pending.length) {
    const node = pending.pop();
    if (!node || typeof node !== "object") continue;
    if ("type" in node && node.type === "SimpleCommand") {
      yield* commandForms(node as SimpleCommandNode, depth);
    }
    const children = Object.values(node);
    for (let i = children.length - 1; i >= 0; i--) pending.push(children[i]);
  }
}

export function evaluateBashPolicy(command: string, { deny }: BashPolicy) {
  for (const simple of simpleCommands(command)) {
    const pattern = deny.find((rule) => matchToolPattern("bash", rule, simple) === true);
    if (pattern !== undefined) {
      const rule = `bash(${pattern})`;
      return {
        code: "bash_command_denied",
        message: `Command denied by tool rule \`${rule}: deny\` (matched: \`${simple}\`).`,
        details: { reason: "deny_rule", rule, command: simple },
      };
    }
  }
}
