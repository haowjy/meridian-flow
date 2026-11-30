import { defineEventHandler, type H3Event } from "nitro/h3";
import { resolveUser } from "../lib/auth.js";
import { createRateLimiter } from "../lib/rate-limit.js";
import { rateLimitRoute } from "../lib/rate-limit-policy.js";

const limiter = createRateLimiter();

// Caddy is the only hop in front of the server and appends the address it saw, so the last entry is the client; earlier entries are whatever the client sent
function clientAddress(event: H3Event): string {
  const forwarded = event.req.headers.get("x-forwarded-for");
  const last = forwarded?.split(",").at(-1)?.trim();
  return last || (event.req.runtime?.node?.req.socket.remoteAddress ?? "unknown");
}

export default defineEventHandler(async (event) => {
  if (event.req.headers.has("upgrade")) return;
  const route = rateLimitRoute(event.req.method, event.url.pathname);
  if (!route) return;
  const user = route.byUser ? await resolveUser(event.req) : null;
  const subject = user ? `user:${user.externalId}` : `ip:${clientAddress(event)}`;
  const decision = limiter.hit(route.policy, subject);
  if (decision.allowed) return;
  return new Response(JSON.stringify({ message: "Too many requests", code: "rate_limited" }), {
    status: 429,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Retry-After": String(decision.retryAfterSeconds),
    },
  });
});
