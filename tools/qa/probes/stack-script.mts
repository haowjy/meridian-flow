import { spawn } from "node:child_process";
import { fileURLToPath } from "node:url";

export function runStackScript(script: URL): Promise<number> {
  return new Promise((resolve, reject) => {
    const child = spawn("bash", [fileURLToPath(script), ...process.argv.slice(2)], {
      stdio: "inherit",
    });
    const stop = () => child.kill("SIGTERM");
    process.once("SIGTERM", stop);
    child.once("error", reject);
    child.once("exit", (code) => {
      process.removeListener("SIGTERM", stop);
      resolve(code ?? 1);
    });
  });
}
