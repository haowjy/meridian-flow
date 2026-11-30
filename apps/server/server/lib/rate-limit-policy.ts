import type { RateLimitPolicy } from "./rate-limit.js";

const MINUTE = 60_000;

// Limits sit far above a writer's pace: they stop floods and runaway spend, never normal writing
const SPEND: RateLimitPolicy = { name: "spend", limit: 120, windowMs: MINUTE };
const UPLOAD: RateLimitPolicy = { name: "upload", limit: 600, windowMs: MINUTE };
const AUTH: RateLimitPolicy = { name: "auth", limit: 120, windowMs: MINUTE };
const GENERAL: RateLimitPolicy = { name: "general", limit: 3000, windowMs: MINUTE };

const SPEND_PATH =
  /^\/api\/threads\/[^/]+\/(messages|send-now|controls|fork|handoff(\/brief)?|turns\/[^/]+\/retry)$/;
const UPLOAD_PATH =
  /^\/api\/(projects\/[^/]+\/(context\/[^/]+\/upload(\/finish)?|imports(\/[^/]+\/files)?)|object-store\/local\/[^/]+)$/;

export interface RateLimitRoute {
  policy: RateLimitPolicy;
  // Signed-in writers share an address when they share an office, so costly routes count per user
  byUser: boolean;
}

// Stripe retries webhooks and the platform probes health: neither is ever limited
export function rateLimitRoute(method: string, pathname: string): RateLimitRoute | null {
  if (pathname === "/healthz" || pathname === "/readyz") return null;
  if (pathname === "/api/billing/webhooks/stripe") return null;
  if (!pathname.startsWith("/api/")) return null;
  if (method === "POST" || method === "PUT") {
    if (SPEND_PATH.test(pathname) || pathname === "/api/billing/checkout-sessions") {
      return { policy: SPEND, byUser: true };
    }
    if (UPLOAD_PATH.test(pathname)) return { policy: UPLOAD, byUser: true };
  }
  if (pathname.startsWith("/api/auth/")) return { policy: AUTH, byUser: false };
  return { policy: GENERAL, byUser: false };
}
