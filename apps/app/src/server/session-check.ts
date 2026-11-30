import { createServerFn, getGlobalStartContext } from "@tanstack/react-start";
import { getAuthKitContext, getAuthkit } from "@workos/authkit-tanstack-react-start";

export type SessionCheck = "authenticated" | "signed-out" | "unavailable";

/** `withAuth` turns every refresh failure into "no user"; this tells a dead session from an outage. */
export const checkSession = createServerFn({ method: "GET" }).handler(
  async (): Promise<SessionCheck> => {
    const { auth, request } = getAuthKitContext();
    if (auth().user) return "authenticated";

    const authkit = await getAuthkit();
    const session = await authkit.getSession(request).catch(() => null);
    if (!session) return "signed-out";
    try {
      // The failed refresh in `withAuth` left the cookie's refresh token unused, so this retries it.
      // A success has rotated that token: its cookie is saved here or the session would be lost.
      const { encryptedSession } = await authkit.refreshSession(session);
      const { response } = await authkit.saveSession(undefined, encryptedSession);
      const { __setPendingHeader } = getGlobalStartContext() as {
        __setPendingHeader: (key: string, value: string) => void;
      };
      for (const cookie of response?.headers.getSetCookie() ?? [])
        __setPendingHeader("Set-Cookie", cookie);
      return "authenticated";
    } catch (error) {
      return refusedByWorkOS(error) ? "signed-out" : "unavailable";
    }
  },
);

function refusedByWorkOS(error: unknown): boolean {
  const status = (error as { cause?: { status?: unknown } } | null)?.cause?.status;
  return status === 400 || status === 401 || status === 403;
}
