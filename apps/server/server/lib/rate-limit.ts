import { HTTPError } from "nitro/h3";

export interface RateLimitPolicy {
  name: string;
  limit: number;
  windowMs: number;
}

export interface RateLimitDecision {
  allowed: boolean;
  retryAfterSeconds: number;
}

const MINUTE = 60_000;
const MAX_KEYS = 50_000;

// Limits sit far above a writer's pace: they stop runaway spend and floods from one account, never normal writing. Per-address flood control belongs to Cloudflare, which sees the real client
export const USER_LIMITS = {
  spend: { name: "spend", limit: 120, windowMs: MINUTE },
  upload: { name: "upload", limit: 600, windowMs: MINUTE },
  mcp: { name: "mcp", limit: 300, windowMs: MINUTE },
} satisfies Record<string, RateLimitPolicy>;

export type UserLimit = keyof typeof USER_LIMITS;

// Fixed-window counters held in this process: Flow runs one server replica, so no shared store. Expired windows are swept once a minute; a new key past MAX_KEYS evicts the oldest-inserted one
export function createRateLimiter(now: () => number = Date.now) {
  const windows = new Map<string, { count: number; resetAt: number }>();
  let nextSweepAt = 0;

  return {
    hit(policy: RateLimitPolicy, subject: string): RateLimitDecision {
      const at = now();
      if (at >= nextSweepAt) {
        nextSweepAt = at + MINUTE;
        for (const [key, window] of windows) if (window.resetAt <= at) windows.delete(key);
      }
      const key = `${policy.name}:${subject}`;
      let window = windows.get(key);
      if (!window || window.resetAt <= at) {
        if (!window && windows.size >= MAX_KEYS) {
          const oldest = windows.keys().next();
          if (!oldest.done) windows.delete(oldest.value);
        }
        window = { count: 0, resetAt: at + policy.windowMs };
        windows.set(key, window);
      }
      window.count += 1;
      return {
        allowed: window.count <= policy.limit,
        retryAfterSeconds: Math.max(1, Math.ceil((window.resetAt - at) / 1000)),
      };
    },
  };
}

const limiter = createRateLimiter();

// Called where a route has resolved its signed-in user, so the quota is per account
export function limitUser(limit: UserLimit, userId: string): void {
  enforceRateLimit(USER_LIMITS[limit], userId);
}

function enforceRateLimit(policy: RateLimitPolicy, subject: string) {
  const decision = limiter.hit(policy, subject);
  if (decision.allowed) return;
  throw new HTTPError({
    status: 429,
    message: "Too many requests",
    data: { code: "rate_limited" },
    headers: { "Retry-After": String(decision.retryAfterSeconds) },
  });
}

type CommentAction = "list" | "create";

const commentLimits = {
  list: { ip: 180, token: 120 },
  create: { ip: 30, token: 15 },
};

export function limitOutputCommentIp(action: CommentAction, ip: string | undefined) {
  enforceRateLimit(
    { name: `outputs-comment-${action}-ip`, limit: commentLimits[action].ip, windowMs: MINUTE },
    ip ?? "unknown",
  );
}

export function limitOutputCommentToken(action: CommentAction, tokenId: string | undefined) {
  if (tokenId)
    enforceRateLimit(
      {
        name: `outputs-comment-${action}-token`,
        limit: commentLimits[action].token,
        windowMs: MINUTE,
      },
      tokenId,
    );
}

export type PlayAction = "create" | "read" | "write" | "turn";
const playLimits = {
  create: { ip: 60, output: 60, player: 60 },
  read: { ip: 240, output: 240, player: 120 },
  write: { ip: 120, output: 120, player: 60 },
  turn: { ip: 60, output: 60, player: 30 },
};

export function limitOutputPlay(
  action: PlayAction,
  scope: "ip" | "output" | "player",
  subject: string,
) {
  enforceRateLimit(
    { name: `outputs-play-${action}-${scope}`, limit: playLimits[action][scope], windowMs: MINUTE },
    subject,
  );
}
