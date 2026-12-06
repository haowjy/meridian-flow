import { devAuthAppliesToRequest, resolveDevAuthUser } from "@meridian/contracts/dev-auth";
import type { UserId } from "@meridian/contracts/runtime";
import { CookieSessionStorage, createAuthService, validateConfig } from "@workos/authkit-session";
import { HTTPError } from "nitro/h3";
import {
  AccountLinkConflictError,
  type ProjectBootstrapRepository,
  type ProvisionedUser,
  type UserRepository,
} from "../domains/projects/index.js";

// WorkOS's default session storage needs a Node request, which Nitro does not give us; split and rejoin on "=" so base64 values survive
class ApiCookieSessionStorage extends CookieSessionStorage<Request, Response> {
  async getCookie(request: Request, name: string): Promise<string | null> {
    const cookieHeader = request.headers.get("cookie");
    if (!cookieHeader) return null;

    for (const cookie of cookieHeader.split(";")) {
      const [rawName, ...rawValue] = cookie.trim().split("=");
      if (rawName !== name) continue;

      try {
        return decodeURIComponent(rawValue.join("="));
      } catch {
        return null;
      }
    }

    return null;
  }
}

export interface ResolvedUser {
  externalId: string;
  userId: UserId;
  email: string;
  name: string | null;
  avatarUrl: string | null;
}

export type ResolvedExternalUser = Omit<ResolvedUser, "userId">;

export interface UserProvisioningDeps {
  users: UserRepository;
  projects: ProjectBootstrapRepository;
  ensureWritingPack(user: ProvisionedUser): void;
}

const authkit = createAuthService({
  sessionStorageFactory: (config) => new ApiCookieSessionStorage(config),
});

let configValidated = false;

async function ensureAuthConfig(): Promise<void> {
  if (configValidated) return;
  await validateConfig();
  configValidated = true;
}

function composeName(firstName: string | null, lastName: string | null): string | null {
  const name = [firstName, lastName]
    .map((part) => part?.trim())
    .filter((part): part is string => Boolean(part))
    .join(" ");
  return name || null;
}

export async function validateAuthConfiguration(): Promise<void> {
  if (resolveDevAuthUser(process.env)) return;
  await ensureAuthConfig();
}

export async function resolveUser(request: Request): Promise<ResolvedExternalUser | null> {
  const devUser = resolveDevAuthUser(process.env);
  if (devUser) {
    if (!devAuthAppliesToRequest(request)) return null;
    return { ...devUser, name: null, avatarUrl: null };
  }
  await ensureAuthConfig();
  const { auth } = await authkit.withAuth(request);
  if (!auth.user) return null;

  return {
    externalId: auth.user.id,
    email: auth.user.email,
    name: composeName(auth.user.firstName, auth.user.lastName),
    avatarUrl: auth.user.profilePictureUrl ?? null,
  };
}

const PROVISION_CACHE_TTL_MS = 60_000;
const PROVISION_CACHE_MAX_ENTRIES = 1_000;

type ProvisionCacheEntry = {
  userId: UserId;
  expiresAt: number;
};

// Weakly keyed by UserRepository so separate server/test instances never share cached entries.
const provisionedUserCaches = new WeakMap<UserRepository, Map<string, ProvisionCacheEntry>>();

function provisionCacheKey(user: ResolvedExternalUser): string {
  return `${user.externalId}\0${user.email}\0${user.name ?? ""}\0${user.avatarUrl ?? ""}`;
}

function cacheFor(users: UserRepository): Map<string, ProvisionCacheEntry> {
  let cache = provisionedUserCaches.get(users);
  if (!cache) {
    cache = new Map();
    provisionedUserCaches.set(users, cache);
  }
  return cache;
}

export async function provisionAuthenticatedUser(
  user: ResolvedExternalUser,
  deps: UserProvisioningDeps,
): Promise<UserId> {
  const cache = cacheFor(deps.users);
  const key = provisionCacheKey(user);
  const now = Date.now();
  const cached = cache.get(key);
  if (cached) {
    if (cached.expiresAt > now) {
      cache.delete(key);
      cache.set(key, cached);
      return cached.userId;
    }
    cache.delete(key);
  }

  let provisioned: ProvisionedUser;
  try {
    provisioned = await deps.users.ensureUser({
      externalId: user.externalId,
      email: user.email,
      name: user.name,
      avatarUrl: user.avatarUrl,
    });
  } catch (error) {
    if (!(error instanceof AccountLinkConflictError)) throw error;
    throw new HTTPError({
      status: 409,
      message:
        "This email is already associated with a different sign-in identity. Sign in with the original account or contact support.",
      data: { code: "account_link_conflict" },
    });
  }

  const bootstrapReady = await deps.projects.ensureDefaultBootstrapReady(provisioned.id);
  deps.ensureWritingPack(provisioned);

  if (bootstrapReady && provisioned.writingPackGivenAt !== null) {
    if (cache.size >= PROVISION_CACHE_MAX_ENTRIES) {
      const oldest = cache.keys().next().value;
      if (oldest !== undefined) cache.delete(oldest);
    }
    cache.set(key, { userId: provisioned.id, expiresAt: now + PROVISION_CACHE_TTL_MS });
  }

  return provisioned.id;
}
