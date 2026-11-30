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

function appOrigins(env: NodeJS.ProcessEnv): (string | null)[] {
  return [env.MERIDIAN_APP_ORIGIN, env.WORKOS_REDIRECT_URI].map(httpOrigin);
}

// Checkout return links may only go to the app's own origin: MERIDIAN_APP_ORIGIN (set per checkout by `pnpm dev`) or the origin of the WorkOS callback. Returns the parsed href, which is what Stripe is given
export function ownReturnUrl(env: NodeJS.ProcessEnv, field: string, value: string): string {
  const allowed = appOrigins(env);
  const origin = httpOrigin(value);
  if (origin === null || !allowed.includes(origin)) {
    throw new BillingRequestError(`${field} must be a URL on this app`);
  }
  return new URL(value).href;
}

export function appUrl(env: NodeJS.ProcessEnv, path: string): string {
  const origin = appOrigins(env).find((candidate) => candidate !== null);
  if (!origin) throw new Error("MERIDIAN_APP_ORIGIN or WORKOS_REDIRECT_URI must be set");
  return new URL(path, origin).href;
}
