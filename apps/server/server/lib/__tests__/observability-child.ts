import { spawn } from "node:child_process";
import { once } from "node:events";
import { rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const serverDirectory = fileURLToPath(new URL("../../../", import.meta.url));
const loader = import.meta.resolve("tsx/esm");

export async function withObservabilityChild(
  fixture: "signal" | "deadline",
  deadlineMs: number | null,
  check: (input: {
    child: ReturnType<typeof spawn>;
    exited: Promise<[number | null, NodeJS.Signals | null]>;
    tracePath: string;
    waitFor: (message: string) => Promise<void>;
  }) => Promise<void>,
) {
  const tracePath = join(tmpdir(), `observability-${crypto.randomUUID()}.log`);
  const fixturePath = fileURLToPath(
    new URL(`./observability-${fixture}-child.ts`, import.meta.url),
  );
  const child = spawn(process.execPath, ["--import", loader, fixturePath, tracePath], {
    cwd: serverDirectory,
    env:
      deadlineMs === null
        ? process.env
        : { ...process.env, SHUTDOWN_DEADLINE_MS: String(deadlineMs) },
    stdio: ["ignore", "pipe", "pipe"],
  });
  const exited = once(child, "close") as Promise<[number | null, NodeJS.Signals | null]>;
  let stdout = "";
  let stderr = "";
  child.stdout?.setEncoding("utf8");
  child.stderr?.setEncoding("utf8");
  child.stdout?.on("data", (chunk: string) => {
    stdout += chunk;
  });
  child.stderr?.on("data", (chunk: string) => {
    stderr += chunk;
  });

  async function waitFor(message: string) {
    await new Promise<void>((resolve, reject) => {
      const cleanup = () => {
        clearTimeout(timeout);
        child.stdout?.off("data", onData);
        child.off("exit", onExit);
        child.off("error", onError);
      };
      const onData = () => {
        if (stdout.includes(message)) {
          cleanup();
          resolve();
        }
      };
      const onExit = (code: number | null, signal: NodeJS.Signals | null) => {
        cleanup();
        reject(
          new Error(`Shutdown fixture exited before ${message}: ${code}/${signal}\n${stderr}`),
        );
      };
      const onError = (error: Error) => {
        cleanup();
        reject(error);
      };
      const timeout = setTimeout(() => {
        cleanup();
        reject(new Error(`Shutdown fixture never reported ${message}\n${stderr}`));
      }, 80_000);
      child.stdout?.on("data", onData);
      child.on("exit", onExit);
      child.on("error", onError);
      if (child.exitCode !== null) onExit(child.exitCode, child.signalCode);
      else onData();
    });
  }

  try {
    await waitFor("ready\n");
    await check({ child, exited, tracePath, waitFor });
    if (fixture === "signal" && stderr) throw new Error(stderr);
    return stderr;
  } finally {
    if (child.exitCode === null && child.signalCode === null) child.kill("SIGKILL");
    await exited;
    await rm(tracePath, { force: true });
  }
}
