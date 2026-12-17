import { timingSafeEqual } from "node:crypto";
import { createError, getRequestHeader, type H3Event } from "nitro/h3";

export function requireMarketplaceAdmin(event: H3Event, configuredToken: string | undefined): void {
  const token = configuredToken?.trim();
  if (!token) {
    throw createError({ statusCode: 404, message: "Not found" });
  }
  const header = getRequestHeader(event, "authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match?.[1]) {
    throw createError({ statusCode: 401, message: "Unauthorized" });
  }
  const supplied = Buffer.from(match[1], "utf8");
  const expected = Buffer.from(token, "utf8");
  if (supplied.length !== expected.length || !timingSafeEqual(supplied, expected)) {
    throw createError({ statusCode: 401, message: "Unauthorized" });
  }
}
