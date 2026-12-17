import { spawn } from "node:child_process";
import fs from "node:fs";
import path from "node:path";
import { applyDevEnvToProcess } from "./lib/dev-env.ts";
import { browserUrl, type DevService, loopbackOrigin, resolveDevPorts } from "./lib/dev-ports.ts";
import {
  browserPorts,
  type ClientBuild,
  cleanDevLocalSandboxes,
  devLocalSandboxRoot,
  type ProcessRef,
  processStart,
  processTree,
  recordIdleStop,
  retireStack,
  sourceStamp,
  terminateTree,
  waitForFreePorts,
  writeStackState,
} from "./lib/dev-stack.ts";
import { publishOnTailnet, readTailnetHost, tailnetUrl } from "./lib/dev-tailscale.ts";

const POLL_MS = 15_000;
const ACTIVE_CENTISECONDS_PER_POLL = 30;
const STOP_GRACE_MS = 5_000;

const repoRoot = fs.realpathSync(path.resolve(import.meta.dirname, "../.."));
let source: ReturnType<typeof sourceStamp>;
const serverOnly = process.argv.includes("--server-only");
const clientBuild: ClientBuild = serverOnly
  ? "none"
  : process.argv.includes("--production-client")
    ? "production"
    : "development";
const www = !serverOnly && process.argv.includes("--www");
const launchEnv = { ...process.env };
const ports = resolveDevPorts(repoRoot);
const idleMinutes = Number(launchEnv.DEV_IDLE_STOP_MINUTES || 60);
if (!Number.isFinite(idleMinutes) || idleMinutes < 0) {
  throw new Error(
    `DEV_IDLE_STOP_MINUTES must be a number of minutes (0 disables), got '${launchEnv.DEV_IDLE_STOP_MINUTES}'`,
  );
}
const reportedStart = processStart(process.pid);
if (!reportedStart) throw new Error("ps did not report the supervisor's own start time");
const ownStart: string = reportedStart;

interface ServiceSpec {
  name: DevService;
  cwd: string;
  command: string;
  args: string[];
  extraEnv?: (base: NodeJS.ProcessEnv) => NodeJS.ProcessEnv;
}

const serverDir = path.join(repoRoot, "apps/server");
const appDir = path.join(repoRoot, "apps/app");
const wwwDir = path.join(repoRoot, "apps/www");

const services: readonly ServiceSpec[] = [
  {
    name: "server",
    cwd: serverDir,
    command: path.join(serverDir, "node_modules/.bin/nitro"),
    args: ["dev"],
    extraEnv: (base) => ({
      NODE_ENV: "development",
      NODE_OPTIONS: [base.NODE_OPTIONS, "--import ./scripts/dev-request-timeout.mjs"]
        .filter(Boolean)
        .join(" "),
    }),
  },
  ...(clientBuild === "none"
    ? []
    : [
        clientBuild === "production"
          ? {
              name: "app" as const,
              cwd: appDir,
              command: process.execPath,
              args: ["--import", "tsx", "scripts/profile-dev-stack.ts"],
              extraEnv: () => ({ APP_ENV: "dev", MERIDIAN_LOCAL_DEV_STACK: "1" }),
            }
          : {
              name: "app" as const,
              cwd: appDir,
              command: path.join(appDir, "node_modules/.bin/vite"),
              args: ["dev"],
            },
      ]),
  ...(www
    ? [
        {
          name: "www" as const,
          cwd: wwwDir,
          command: path.join(wwwDir, "node_modules/.bin/vite"),
          args: ["dev"],
        },
      ]
    : []),
];

let tailnetHost: string | undefined;
let generation = 0;
let lastActiveAt = Date.now();
let lastPublishedAt = 0;
let runningServices: ProcessRef[] = [];
let stopping = false;
let restartInFlight: Promise<void> | null = null;

function log(message: string): void {
  console.log(`[dev] ${message}`);
}

function errorText(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function publish(): void {
  lastPublishedAt = Date.now();
  writeStackState(repoRoot, {
    pid: process.pid,
    processStart: ownStart,
    services: runningServices,
    source,
    clientBuild,
    www,
    tailnetHost,
    ports,
    generation,
    lastActiveAt: new Date(lastActiveAt).toISOString(),
  });
}

function serviceEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...launchEnv };
  applyDevEnvToProcess(repoRoot, env);
  env.MERIDIAN_API_ORIGIN = loopbackOrigin(ports.server);
  const pageOrigin = (port: number) =>
    tailnetHost ? tailnetUrl(tailnetHost, port) : browserUrl(port);
  env.MERIDIAN_APP_ORIGIN = pageOrigin(ports.app);
  if (www) env.MERIDIAN_WWW_ORIGIN = pageOrigin(ports.www);
  env.APP_DEBUG ??= "1";
  env.HOST = "127.0.0.1";
  env.SANDBOX_LOCAL_ROOT ??= devLocalSandboxRoot(repoRoot);
  const nodeBinDir = path.dirname(process.execPath);
  env.PATH = env.PATH ? `${nodeBinDir}${path.delimiter}${env.PATH}` : nodeBinDir;
  return env;
}

function startServices(): void {
  cleanDevLocalSandboxes(repoRoot);
  const env = serviceEnv();
  source = sourceStamp(repoRoot);
  generation += 1;
  runningServices = [];
  for (const service of services) {
    const child = spawn(service.command, service.args, {
      cwd: service.cwd,
      env: {
        ...env,
        ...(service.extraEnv ? service.extraEnv(env) : {}),
        PORT: String(ports[service.name]),
      },
      stdio: ["ignore", "inherit", "inherit"],
    });
    child.once("exit", (code, signal) => {
      if (stopping || restartInFlight) return;
      void shutdown(`${service.name} exited (code=${code}, signal=${signal})`, 1);
    });
    // A missing binary emits `error` and never `exit`; unhandled, it would crash the supervisor and orphan the other services
    child.once("error", (error) => {
      void shutdown(`${service.name} could not start: ${error.message}`, 1);
    });
    const start = child.pid === undefined ? null : processStart(child.pid);
    if (child.pid !== undefined && start) runningServices.push({ pid: child.pid, start });
  }
  publish();
}

async function stopServices(): Promise<void> {
  await terminateTree(
    processTree(process.pid).filter((info) => info.pid !== process.pid),
    STOP_GRACE_MS,
  );
}

async function shutdown(reason: string, code = 0): Promise<void> {
  if (stopping) return;
  stopping = true;
  log(`stopping: ${reason}`);
  // Wait out a restart in flight; it sees `stopping` and starts nothing, so no service is born after the tree below is taken
  await restartInFlight;
  await stopServices();
  try {
    retireStack(repoRoot, { pid: process.pid, tailnetHost, ports, clientBuild, www });
  } catch (error) {
    log(errorText(error));
    process.exit(1);
  }
  process.exit(code);
}

async function restart(): Promise<void> {
  log("restarting services");
  await stopServices();
  if (stopping) return;
  await waitForFreePorts(
    services.map((service) => ports[service.name]),
    10_000,
  );
  if (stopping) return;
  startServices();
}

function watch(): void {
  let previous = new Map<number, number>();
  setInterval(() => {
    if (stopping || restartInFlight) return;
    if (!fs.existsSync(path.join(repoRoot, ".git"))) {
      void shutdown("checkout removed");
      return;
    }
    const current = new Map(
      processTree(process.pid)
        .filter((info) => info.pid !== process.pid)
        .map((info) => [info.pid, info.cpuCentiseconds]),
    );
    let used = 0;
    for (const [pid, cpu] of current) used += Math.max(0, cpu - (previous.get(pid) ?? 0));
    previous = current;
    if (used >= ACTIVE_CENTISECONDS_PER_POLL) {
      lastActiveAt = Date.now();
      if (lastActiveAt - lastPublishedAt >= 60_000) publish();
    } else if (idleMinutes > 0 && Date.now() - lastActiveAt >= idleMinutes * 60_000) {
      recordIdleStop(repoRoot, idleMinutes);
      void shutdown(`idle for ${idleMinutes} min`);
    }
  }, POLL_MS);
}

process.on("SIGTERM", () => void shutdown("SIGTERM"));
process.on("SIGINT", () => void shutdown("SIGINT"));
process.on("SIGUSR2", () => {
  if (stopping || restartInFlight) return;
  restartInFlight = restart().then(
    () => {
      restartInFlight = null;
    },
    (error: unknown) => {
      restartInFlight = null;
      void shutdown(`restart failed: ${errorText(error)}`, 1);
    },
  );
});

if (process.argv.includes("--tailscale")) {
  try {
    tailnetHost = readTailnetHost();
    // The record names the tailnet host before any route exists, so a stack that dies at any later point still has its routes removed by `pnpm dev --stop`
    publish();
    publishOnTailnet(tailnetHost, browserPorts({ ports, clientBuild, www }));
  } catch (error) {
    await shutdown(errorText(error), 1);
  }
  log(`published on the tailnet as ${tailnetHost}`);
}
log(`starting ${services.map((service) => `${service.name}:${ports[service.name]}`).join(" ")}`);
startServices();
watch();
