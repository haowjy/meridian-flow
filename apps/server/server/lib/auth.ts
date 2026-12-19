import { devAuthAppliesToRequest, resolveDevAuthUser } from "@meridian/contracts/dev-auth";
import type { UserId } from "@meridian/contracts/runtime";
import {
  CookieSessionStorage,
  createAuthService,
  validateConfig,
  type User as WorkOsUser,
} from "@workos/authkit-session";
import { HTTPError } from "nitro/h3";
import {
  AccountLinkConflictError,
  type ProjectBootstrapRepository,
  type ProvisionedUser,
  type UserRepository,
} from "../domains/projects/index.js";
import type { TelemetrySink } from "../domains/telemetry/index.js";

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
  telemetry?: Pick<TelemetrySink, "capture">;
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

function toResolvedExternalUser(
  user: Pick<WorkOsUser, "id" | "email" | "firstName" | "lastName" | "profilePictureUrl">,
): ResolvedExternalUser {
  return {
    externalId: user.id,
    email: user.email,
    name: composeName(user.firstName, user.lastName),
    avatarUrl: user.profilePictureUrl ?? null,
  };
}

function isWorkOsNotFound(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "status" in error &&
    (error as { status: unknown }).status === 404
  );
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

  return toResolvedExternalUser(auth.user);
}

export async function resolveWorkOsUserById(
  externalId: string,
): Promise<ResolvedExternalUser | null> {
  await ensureAuthConfig();
  try {
    const user = await authkit.getWorkOS().userManagement.getUser(externalId);
    return toResolvedExternalUser(user);
  } catch (error) {
    if (isWorkOsNotFound(error)) return null;
    throw error;
  }
}

export async function provisionAuthenticatedUser(
  user: ResolvedExternalUser,
  deps: UserProvisioningDeps,
): Promise<UserId> {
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

  await deps.projects.ensureDefaultBootstrapReady(provisioned.id);
  deps.ensureWritingPack(provisioned);
  if (provisioned.created) {
    deps.telemetry?.capture({
      distinctId: provisioned.id,
      event: "user_signed_up",
      properties: {},
    });
  }
  return provisioned.id;
}
