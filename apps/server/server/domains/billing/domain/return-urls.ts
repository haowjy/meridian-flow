import { BillingRequestError } from "./errors.js";

function originOf(value: string | undefined): string | null {
  if (!value) return null;
  try {
    return new URL(value).origin;
  } catch {
    return null;
  }
}

// Checkout and portal return links may only go to the app's own origin: MERIDIAN_APP_ORIGIN (set per checkout by `pnpm dev`) or the origin of the WorkOS callback
export function assertOwnReturnUrl(env: NodeJS.ProcessEnv, field: string, value: string): void {
  const allowed = [env.MERIDIAN_APP_ORIGIN, env.WORKOS_REDIRECT_URI]
    .map(originOf)
    .filter((origin): origin is string => origin !== null);
  if (originOf(value) === null || !allowed.includes(originOf(value) as string)) {
    throw new BillingRequestError(`${field} must be a URL on this app`);
  }
}
