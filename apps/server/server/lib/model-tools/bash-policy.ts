import type { BashPolicy } from "@meridian/contracts/agents";
import { matchToolPattern } from "@meridian-flow/mars-schema";
import { parse, type SimpleCommandNode, type WordNode } from "just-bash";

const wrapperOptions: Record<string, string> = {
  env: "u C S P --unset --chdir --split-string",
  command: "",
  exec: "a",
  nohup: "",
  time: "f o --format --output",
  timeout: "k s --kill-after --signal",
  nice: "n --adjustment",
  sudo: "C D g h p R r t T U u --close-from --chdir --group --host --prompt --chroot --role --type --command-timeout --other-user --user",
  xargs:
    "a d E I L n P s --arg-file --delimiter --eof --replace --max-lines --max-args --max-procs --max-chars --process-slot-var",
  stdbuf: "i o e --input --output --error",
  busybox: "",
};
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

function optionEnd(args: readonly (string | undefined)[], start: number, needsValue: string) {
  const valueOptions = new Set(needsValue.split(" "));
  let index = start;
  while (index < args.length) {
    const flag = args[index];
    if (flag === "--") return index + 1;
    if (!flag?.startsWith("-") || flag === "-") break;
    const long = flag.startsWith("--");
    if (
      valueOptions.has(long ? flag : flag.slice(-1)) &&
      (long || ![...flag.slice(1, -1)].some((letter) => valueOptions.has(letter)))
    )
      index++;
    index++;
  }
  return index;
}

type Form = { text: string; opaque?: true };

function* commandForms(node: SimpleCommandNode, depth: number, piped: boolean): Generator<Form> {
  if (!node.name) return;
  const words = [node.name, ...node.args];
  const text = words.map((word) => wordText(word.parts));
  let index = 0;
  for (;;) {
    const command = text[index];
    if (command === undefined) return;
    yield { text: text.slice(index).join(" ") };
    if (!Object.hasOwn(wrapperOptions, command)) break;
    index = optionEnd(text, index + 1, wrapperOptions[command]);
    if (command === "timeout") index++;
    if (command === "env" || command === "sudo") while (assignment.test(text[index] ?? "")) index++;
    if (command === "xargs") piped = true;
  }

  const shell = text[index];
  let script: WordNode[] | undefined;
  if (shell === "eval") script = words.slice(text[index + 1] === "--" ? index + 2 : index + 1);
  if (shell === "sh" || shell === "bash") {
    if (piped || node.redirections.some(({ target }) => target.type === "HereDoc")) {
      yield { text: text.slice(index).join(" "), opaque: true };
      return;
    }
    for (let flagAt = index + 1; flagAt < text.length; flagAt++) {
      const flag = text[flagAt];
      if (!flag?.startsWith("-") || flag === "--" || flag === "-") break;
      if (/^-[a-zA-Z]*c[a-zA-Z]*$/.test(flag)) {
        if (words[flagAt + 1]) script = [words[flagAt + 1]];
        break;
      }
      if (["--init-file", "--rcfile", "-o", "-O"].includes(flag)) flagAt++;
    }
  }
  if (!script) return;
  const inner = script.map((word) => wordText(word.parts, true));
  if (depth >= maxShellDepth || inner.some((part) => part === undefined))
    yield { text: text.slice(index).join(" "), opaque: true };
  else yield* simpleCommands(inner.join(" "), depth + 1);
}

function* simpleCommands(command: string, depth = 0): Generator<Form> {
  let ast: ReturnType<typeof parse>;
  try {
    ast = parse(command);
  } catch {
    yield { text: command.trim() };
    return;
  }

  // Substitutions can be nested in words, assignments, redirections, and control flow.
  const pending: Array<{ node: unknown; piped?: boolean }> = [{ node: ast }];
  while (pending.length) {
    const item = pending.pop();
    if (!item?.node || typeof item.node !== "object") continue;
    const { node, piped = false } = item;
    if ("type" in node && node.type === "SimpleCommand")
      yield* commandForms(node as SimpleCommandNode, depth, piped);
    if (
      "type" in node &&
      node.type === "Pipeline" &&
      "commands" in node &&
      Array.isArray(node.commands)
    ) {
      for (let i = node.commands.length - 1; i >= 0; i--)
        pending.push({ node: node.commands[i], piped: piped || i > 0 });
      continue;
    }
    const children = Object.values(node);
    for (let i = children.length - 1; i >= 0; i--) pending.push({ node: children[i], piped });
  }
}

export function evaluateBashPolicy(command: string, { deny }: BashPolicy) {
  for (const { text: simple, opaque } of simpleCommands(command)) {
    const pattern = opaque
      ? deny[0]
      : deny.find((rule) => matchToolPattern("bash", rule, simple) === true);
    if (pattern !== undefined) {
      const rule = `bash(${pattern})`;
      return {
        code: "bash_command_denied",
        message: opaque
          ? `Command denied by tool rule \`${rule}: deny\` (script cannot be checked).`
          : `Command denied by tool rule \`${rule}: deny\` (matched: \`${simple}\`).`,
        details: { reason: "deny_rule", rule, command: simple },
      };
    }
  }
}
