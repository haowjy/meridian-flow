import { BillingRequestError } from "./errors.js";

function httpOrigin(value: string | undefined): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return url.protocol === "https:" || url.protocol === "http:" ? url.origin : null;
  } catch {
    return null;
  }
}

// Checkout and portal return links may only go to the app's own origin: MERIDIAN_APP_ORIGIN (set per checkout by `pnpm dev`) or the origin of the WorkOS callback. Returns the parsed href, which is what Stripe is given
export function ownReturnUrl(env: NodeJS.ProcessEnv, field: string, value: string): string {
  const allowed = [env.MERIDIAN_APP_ORIGIN, env.WORKOS_REDIRECT_URI].map(httpOrigin);
  const origin = httpOrigin(value);
  if (origin === null || !allowed.includes(origin)) {
    throw new BillingRequestError(`${field} must be a URL on this app`);
  }
  return new URL(value).href;
}
