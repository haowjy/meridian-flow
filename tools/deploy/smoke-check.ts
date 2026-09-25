#!/usr/bin/env node
/** Runtime contract for the same-origin production ingress. */

type Check = { name: string; run: () => Promise<void>; passed: boolean; detail: string };

const LOGIN_MARKER = "Get the story out of your head and onto the page.";

function options(args: string[]): { baseUrl: URL; release?: string; timeoutSeconds: number } {
  const [base, ...flags] = args;
  if (!base)
    throw new Error(
      "Usage: node tools/deploy/smoke-check.ts <baseUrl> [--expect-release <sha>] [--timeout <seconds>]",
    );
  const result: { baseUrl: URL; release?: string; timeoutSeconds: number } = {
    baseUrl: new URL(base),
    timeoutSeconds: 90,
  };
  for (let i = 0; i < flags.length; i += 1) {
    const flag = flags[i];
    const value = flags[i + 1];
    if (flag === "--expect-release" && value) {
      result.release = value;
      i += 1;
    } else if (flag === "--timeout" && value && /^[1-9][0-9]*$/.test(value)) {
      result.timeoutSeconds = Number(value);
      i += 1;
    } else {
      throw new Error(`Unknown or incomplete option: ${flag}`);
    }
  }
  return result;
}

async function get(path: string): Promise<Response> {
  return fetch(new URL(path, config.baseUrl), {
    redirect: "manual",
    signal: AbortSignal.timeout(Math.max(1, Math.min(8_000, deadline - Date.now()))),
  });
}

function checkWebSocket(): Promise<void> {
  return new Promise((resolve, reject) => {
    const url = new URL("/ws/yjs", config.baseUrl);
    url.protocol = url.protocol === "https:" ? "wss:" : "ws:";
    const socket = new WebSocket(url);
    const timer = setTimeout(
      () => {
        socket.close();
        reject(new Error("websocket upgrade timed out"));
      },
      Math.max(1, Math.min(8_000, deadline - Date.now())),
    );
    socket.addEventListener(
      "open",
      () => {
        clearTimeout(timer);
        socket.close();
        resolve();
      },
      { once: true },
    );
    socket.addEventListener(
      "error",
      () => {
        clearTimeout(timer);
        socket.close();
        reject(new Error("websocket upgrade failed (expected HTTP 101)"));
      },
      { once: true },
    );
  });
}

let config: ReturnType<typeof options>;
let deadline = 0;

async function main(): Promise<void> {
  config = options(process.argv.slice(2));
  deadline = Date.now() + config.timeoutSeconds * 1_000;
  const checks: Check[] = [
    {
      name: "server /healthz",
      passed: false,
      detail: "not checked",
      run: async () => {
        const response = await get("/healthz");
        if (response.status !== 200)
          throw new Error(`expected HTTP 200, received ${response.status}`);
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || !("release" in body))
          throw new Error("response has no release field");
        if (config.release && body.release !== config.release) {
          throw new Error(`release is ${String(body.release)}, expected ${config.release}`);
        }
      },
    },
    {
      name: "server /readyz",
      passed: false,
      detail: "not checked",
      run: async () => {
        const response = await get("/readyz");
        if (response.status !== 200)
          throw new Error(`expected HTTP 200, received ${response.status}`);
        const body: unknown = await response.json();
        if (!body || typeof body !== "object" || !("ready" in body) || body.ready !== true) {
          throw new Error("response does not contain ready:true");
        }
      },
    },
    {
      name: "app / redirect",
      passed: false,
      detail: "not checked",
      run: async () => {
        const response = await get("/");
        if (response.status !== 307)
          throw new Error(`expected HTTP 307, received ${response.status}`);
        if (!response.headers.get("location")) throw new Error("redirect has no Location header");
      },
    },
    {
      name: "app /login",
      passed: false,
      detail: "not checked",
      run: async () => {
        const response = await get("/login");
        if (response.status !== 200)
          throw new Error(`expected HTTP 200, received ${response.status}`);
        if (!(await response.text()).includes(LOGIN_MARKER))
          throw new Error("response is missing the production login marker");
      },
    },
    { name: "websocket /ws/yjs", passed: false, detail: "not checked", run: checkWebSocket },
  ];

  while (Date.now() < deadline && checks.some((check) => !check.passed)) {
    await Promise.all(
      checks
        .filter((check) => !check.passed)
        .map(async (check) => {
          try {
            await check.run();
            check.passed = true;
            check.detail = "passed";
          } catch (error) {
            check.detail = error instanceof Error ? error.message : String(error);
          }
        }),
    );
    if (checks.some((check) => !check.passed) && Date.now() < deadline) {
      await new Promise((resolve) =>
        setTimeout(resolve, Math.min(1_000, Math.max(0, deadline - Date.now()))),
      );
    }
  }

  const rows = checks.map((check) => ({
    check: check.name,
    result: check.passed ? "PASS" : "FAIL",
    detail: check.detail,
  }));
  console.table(rows);
  const failed = checks.filter((check) => !check.passed);
  if (failed.length > 0) {
    console.error(`Smoke checks failed: ${failed.map((check) => check.name).join(", ")}`);
    process.exitCode = 1;
  }
}

main().catch((error) => {
  console.error(error instanceof Error ? error.message : String(error));
  process.exitCode = 1;
});
