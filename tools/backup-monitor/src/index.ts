export interface Env {
  BACKUPS_STAGING?: R2Bucket;
  BACKUPS_PRODUCTION?: R2Bucket;
  EMAIL: SendEmail;
  ALERT_FROM_EMAIL: string;
  ALERT_TO_EMAIL: string;
  ENABLED_ENVIRONMENTS?: string;
  MONITOR_TOKEN?: string;
}

type EnvironmentName = "staging" | "production";
type JobName = "archive" | "backup" | "drill";
type FailureKind = "missing" | "invalid" | "failed" | "stale";

interface JobSpec {
  name: JobName;
  maxAgeMs: number;
  thresholdLabel: string;
}

interface Heartbeat {
  job?: string;
  environment?: string;
  status: string;
  timestamp: string;
  detail?: string;
}

interface AlertState {
  status: "ok" | "failing";
  since: string;
  lastAlertedAt?: string;
  kind?: FailureKind;
  reason?: string;
}

interface JobCheckResult {
  job: JobName;
  status: "ok" | "failing";
  kind?: FailureKind;
  reason: string;
  heartbeatTimestamp?: string;
  transition: "none" | "alert" | "recovery";
  emailSent: boolean;
}

const MINUTE = 60 * 1000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const WEEK = 7 * DAY;
const WEEKLY_SUMMARY_CRON = "0 13 * * 1";

const JOBS: readonly JobSpec[] = [
  { name: "archive", maxAgeMs: 15 * MINUTE, thresholdLabel: "15m" },
  { name: "backup", maxAgeMs: 26 * HOUR, thresholdLabel: "26h" },
  { name: "drill", maxAgeMs: 7 * DAY + 6 * HOUR, thresholdLabel: "7d 6h" },
];

// One missed email must not hide a failure that lasts for days.
const REMINDER_INTERVAL_MS = DAY;

const KNOWN_ENVIRONMENTS = new Set<EnvironmentName>(["staging", "production"]);

function heartbeatKey(job: JobName): string {
  return `heartbeats/${job}.json`;
}

function stateKey(job: JobName): string {
  return `monitor/state/${job}.json`;
}

function getBucket(env: Env, environment: EnvironmentName): R2Bucket | undefined {
  return environment === "staging" ? env.BACKUPS_STAGING : env.BACKUPS_PRODUCTION;
}

function parseEnabledEnvironments(raw: string | undefined): EnvironmentName[] {
  if (!raw) return [];
  const envs: EnvironmentName[] = [];
  for (const part of raw.split(",")) {
    const trimmed = part.trim().toLowerCase();
    if (!trimmed) continue;
    if (KNOWN_ENVIRONMENTS.has(trimmed as EnvironmentName)) {
      envs.push(trimmed as EnvironmentName);
    } else {
      console.error(
        `[backup-monitor] ignoring unknown environment in ENABLED_ENVIRONMENTS: ${trimmed}`,
      );
    }
  }
  return envs;
}

function formatDuration(ms: number): string {
  const totalMinutes = Math.max(0, Math.round(ms / MINUTE));
  const days = Math.floor(totalMinutes / (24 * 60));
  const hours = Math.floor((totalMinutes % (24 * 60)) / 60);
  const minutes = totalMinutes % 60;
  const parts: string[] = [];
  if (days > 0) parts.push(`${days}d`);
  if (hours > 0) parts.push(`${hours}h`);
  if (minutes > 0 || parts.length === 0) parts.push(`${minutes}m`);
  return parts.join(" ");
}

function evaluateHeartbeat(
  rawText: string | null,
  spec: JobSpec,
  nowMs: number,
): { status: "ok" | "failing"; kind?: FailureKind; reason: string; heartbeatTimestamp?: string } {
  if (rawText === null) {
    return {
      status: "failing",
      kind: "missing",
      reason: `no heartbeat object found at ${heartbeatKey(spec.name)}`,
    };
  }

  let parsed: Heartbeat;
  try {
    parsed = JSON.parse(rawText) as Heartbeat;
  } catch (err) {
    return {
      status: "failing",
      kind: "invalid",
      reason: `malformed JSON in ${heartbeatKey(spec.name)}: ${err instanceof Error ? err.message : String(err)}`,
    };
  }

  if (
    typeof parsed !== "object" ||
    parsed === null ||
    typeof parsed.status !== "string" ||
    typeof parsed.timestamp !== "string"
  ) {
    return {
      status: "failing",
      kind: "invalid",
      reason: `heartbeat ${heartbeatKey(spec.name)} missing required status or timestamp`,
    };
  }

  const tsMs = Date.parse(parsed.timestamp);
  if (Number.isNaN(tsMs)) {
    return {
      status: "failing",
      kind: "invalid",
      reason: `heartbeat ${heartbeatKey(spec.name)} has unparseable timestamp: ${parsed.timestamp}`,
    };
  }

  const detail = typeof parsed.detail === "string" && parsed.detail ? parsed.detail : "(no detail)";

  if (parsed.status !== "ok") {
    return {
      status: "failing",
      kind: "failed",
      heartbeatTimestamp: parsed.timestamp,
      reason: `job reported status=${parsed.status} at ${parsed.timestamp}: ${detail}`,
    };
  }

  const ageMs = nowMs - tsMs;
  if (ageMs > spec.maxAgeMs) {
    return {
      status: "failing",
      kind: "stale",
      heartbeatTimestamp: parsed.timestamp,
      reason: `last ok heartbeat was ${formatDuration(ageMs)} ago at ${parsed.timestamp} (threshold ${spec.thresholdLabel})`,
    };
  }

  return {
    status: "ok",
    heartbeatTimestamp: parsed.timestamp,
    reason: detail,
  };
}

async function readState(bucket: R2Bucket, job: JobName): Promise<AlertState | null> {
  const obj = await bucket.get(stateKey(job));
  if (!obj) return null;
  try {
    const parsed = JSON.parse(await obj.text()) as AlertState;
    if (parsed && (parsed.status === "ok" || parsed.status === "failing")) {
      return parsed;
    }
  } catch (err) {
    console.warn(`[backup-monitor] ignoring unreadable state ${stateKey(job)}: ${String(err)}`);
  }
  return null;
}

async function writeState(bucket: R2Bucket, job: JobName, state: AlertState): Promise<void> {
  await bucket.put(stateKey(job), `${JSON.stringify(state, null, 2)}\n`, {
    httpMetadata: { contentType: "application/json" },
  });
}

async function sendEmail(env: Env, subject: string, text: string): Promise<void> {
  if (!env.ALERT_TO_EMAIL) {
    throw new Error("ALERT_TO_EMAIL secret is not configured");
  }
  if (!env.ALERT_FROM_EMAIL) {
    throw new Error("ALERT_FROM_EMAIL var is not configured");
  }
  await env.EMAIL.send({
    to: env.ALERT_TO_EMAIL,
    from: env.ALERT_FROM_EMAIL,
    subject,
    text,
  });
}

async function checkEnvironment(
  env: Env,
  environment: EnvironmentName,
  nowMs: number,
): Promise<{ environment: EnvironmentName; jobs: JobCheckResult[] }> {
  const bucket = getBucket(env, environment);
  if (!bucket) {
    throw new Error(`No R2 bucket binding configured for environment "${environment}"`);
  }

  const nowIso = new Date(nowMs).toISOString();
  const dbApp = environment === "staging" ? "meridian-flow-db-staging" : "meridian-flow-db";
  const jobs: JobCheckResult[] = [];

  for (const spec of JOBS) {
    const obj = await bucket.get(heartbeatKey(spec.name));
    const rawText = obj ? await obj.text() : null;
    const evaluation = evaluateHeartbeat(rawText, spec, nowMs);
    const prev = await readState(bucket, spec.name);
    const prevStatus = prev?.status ?? "ok";

    let transition: "none" | "alert" | "recovery" = "none";
    let emailSent = false;

    const lastAlertedMs = Date.parse(prev?.lastAlertedAt ?? "");
    const isReminder = prevStatus === "failing" && !(nowMs - lastAlertedMs < REMINDER_INTERVAL_MS);

    if (evaluation.status === "failing" && (prevStatus === "ok" || isReminder)) {
      transition = "alert";
      const kind = evaluation.kind ?? "failed";
      const since = isReminder && prev?.since ? prev.since : nowIso;
      const stillFailing = isReminder ? ` (still failing since ${since})` : "";
      const subject = `[Meridian Flow] [${environment}] backup alert: ${spec.name} ${kind}${stillFailing}`;
      const body = [
        `Environment: ${environment}`,
        `Job: ${spec.name} (threshold: ${spec.thresholdLabel})`,
        `Problem: ${kind}`,
        `Failing since: ${since}`,
        `Detail: ${evaluation.reason}`,
        `Checked at: ${nowIso}`,
        "",
        `Inspect logs: fly logs --app ${dbApp}`,
        `Run manually: fly ssh console --app ${dbApp} -C "pg-${spec.name === "archive" ? "archive-check" : spec.name === "backup" ? "backup" : "restore-drill"}"`,
      ].join("\n");

      await sendEmail(env, subject, body);
      emailSent = true;
      await writeState(bucket, spec.name, {
        status: "failing",
        since,
        lastAlertedAt: nowIso,
        kind,
        reason: evaluation.reason,
      });
    } else if (prevStatus === "failing" && evaluation.status === "ok") {
      transition = "recovery";
      const subject = `[Meridian Flow] [${environment}] backup recovered: ${spec.name} ok`;
      const failingDuration =
        prev?.since && !Number.isNaN(Date.parse(prev.since))
          ? formatDuration(nowMs - Date.parse(prev.since))
          : "unknown";
      const body = [
        `Environment: ${environment}`,
        `Job: ${spec.name}`,
        `Status: ok`,
        `Heartbeat at: ${evaluation.heartbeatTimestamp ?? nowIso}`,
        `Detail: ${evaluation.reason}`,
        `Failing duration: ${failingDuration} (since ${prev?.since ?? "unknown"})`,
        `Checked at: ${nowIso}`,
      ].join("\n");

      await sendEmail(env, subject, body);
      emailSent = true;
      await writeState(bucket, spec.name, {
        status: "ok",
        since: nowIso,
        lastAlertedAt: nowIso,
      });
    }

    jobs.push({
      job: spec.name,
      status: evaluation.status,
      kind: evaluation.kind,
      reason: evaluation.reason,
      heartbeatTimestamp: evaluation.heartbeatTimestamp,
      transition,
      emailSent,
    });
  }

  return { environment, jobs };
}

function timingSafeEqual(a: string, b: string): boolean {
  const enc = new TextEncoder();
  const aBytes = enc.encode(a);
  const bBytes = enc.encode(b);
  if (aBytes.length !== bBytes.length) return false;
  let diff = 0;
  for (let i = 0; i < aBytes.length; i++) {
    diff |= aBytes[i] ^ bBytes[i];
  }
  return diff === 0;
}

async function sendWeeklySummary(
  env: Env,
  environments: EnvironmentName[],
  nowMs: number,
): Promise<void> {
  const nowIso = new Date(nowMs).toISOString();
  const weekAgoMs = nowMs - WEEK;
  let hadFailure = false;
  const sections: string[] = [];

  for (const environment of environments) {
    const bucket = getBucket(env, environment);
    if (!bucket) {
      throw new Error(`No R2 bucket binding configured for environment "${environment}"`);
    }

    const lines: string[] = [`Environment: ${environment}`];
    for (const spec of JOBS) {
      const obj = await bucket.get(heartbeatKey(spec.name));
      const rawText = obj ? await obj.text() : null;
      const evaluation = evaluateHeartbeat(rawText, spec, nowMs);
      const state = await readState(bucket, spec.name);

      const recoveredThisWeek =
        state?.status === "ok" &&
        !Number.isNaN(Date.parse(state.since)) &&
        Date.parse(state.since) >= weekAgoMs;

      if (evaluation.status === "failing" || state?.status === "failing" || recoveredThisWeek) {
        hadFailure = true;
      }

      const lastOk =
        evaluation.status === "ok" || evaluation.kind === "stale"
          ? (evaluation.heartbeatTimestamp ?? "unknown")
          : "unknown";

      if (evaluation.status === "ok") {
        const note = recoveredThisWeek && state ? `; recovered at ${state.since}` : "";
        lines.push(`  - ${spec.name}: ok (last ok: ${lastOk}${note})`);
      } else {
        lines.push(
          `  - ${spec.name}: FAILING (${evaluation.kind ?? "failed"}; last ok: ${lastOk}; ${evaluation.reason})`,
        );
      }
    }
    sections.push(lines.join("\n"));
  }

  const subject = hadFailure
    ? "[Meridian Flow] weekly backup summary: failures this week"
    : "[Meridian Flow] weekly backup summary: all healthy";
  const header = hadFailure
    ? "Weekly backup summary: one or more jobs failed or were unhealthy in the past 7 days."
    : "Weekly backup summary: all enabled backup jobs are healthy with no failures in the past 7 days.";
  const body = [header, "", ...sections, "", `Checked at: ${nowIso}`].join("\n");

  await sendEmail(env, subject, body);
  console.log(`[backup-monitor] sent weekly summary (hadFailure=${hadFailure})`);
}

export default {
  async scheduled(
    controller: ScheduledController,
    env: Env,
    _ctx: ExecutionContext,
  ): Promise<void> {
    const environments = parseEnabledEnvironments(env.ENABLED_ENVIRONMENTS);
    if (environments.length === 0) {
      console.log("[backup-monitor] no enabled environments; skipping scheduled check");
      return;
    }

    const nowMs = Date.now();
    if (controller.cron === WEEKLY_SUMMARY_CRON) {
      await sendWeeklySummary(env, environments, nowMs);
      return;
    }

    const errors: unknown[] = [];
    for (const environment of environments) {
      try {
        const result = await checkEnvironment(env, environment, nowMs);
        console.log(`[backup-monitor] checked ${environment}:`, JSON.stringify(result.jobs));
      } catch (err) {
        console.error(`[backup-monitor] error checking ${environment}:`, err);
        errors.push(err);
      }
    }
    // Rethrow so Cloudflare records the cron run as failed instead of a silent success.
    if (errors.length > 0) {
      throw new AggregateError(errors, "backup-monitor check failed");
    }
  },

  async fetch(request: Request, env: Env): Promise<Response> {
    const url = new URL(request.url);
    if (request.method !== "POST" || url.pathname !== "/check") {
      return new Response("Not Found", { status: 404 });
    }

    const expectedToken = env.MONITOR_TOKEN;
    if (!expectedToken) {
      return new Response("Not Found", { status: 404 });
    }

    const auth = request.headers.get("Authorization") ?? "";
    const prefix = "Bearer ";
    if (!auth.startsWith(prefix) || !timingSafeEqual(auth.slice(prefix.length), expectedToken)) {
      return new Response("Unauthorized", { status: 401 });
    }

    const requestedEnv = url.searchParams.get("env")?.trim().toLowerCase();
    let targets: EnvironmentName[];
    if (requestedEnv) {
      if (!KNOWN_ENVIRONMENTS.has(requestedEnv as EnvironmentName)) {
        return Response.json({ error: `Unknown environment: ${requestedEnv}` }, { status: 400 });
      }
      targets = [requestedEnv as EnvironmentName];
    } else {
      targets = parseEnabledEnvironments(env.ENABLED_ENVIRONMENTS);
    }

    const nowMs = Date.now();
    try {
      const results = [];
      for (const environment of targets) {
        results.push(await checkEnvironment(env, environment, nowMs));
      }
      return Response.json({ checkedAt: new Date(nowMs).toISOString(), results });
    } catch (err) {
      const message = err instanceof Error ? `${err.name}: ${err.message}` : String(err);
      const code =
        typeof err === "object" && err !== null && "code" in err
          ? String((err as { code?: unknown }).code)
          : undefined;
      return Response.json({ error: message, code }, { status: 500 });
    }
  },
} satisfies ExportedHandler<Env>;
