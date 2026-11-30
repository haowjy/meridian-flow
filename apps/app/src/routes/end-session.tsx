import { createFileRoute, redirect } from "@tanstack/react-router";
import { createServerFn } from "@tanstack/react-start";
import { getAuth, getSignInUrl, signOut } from "@workos/authkit-tanstack-react-start";

import { localPath } from "@/lib/local-path";
import { resolveAuthRedirectUri } from "@/server/auth-redirect-uri";
import { getAppServerConfig } from "@/server/config";
import { requestFromServerHeaders } from "@/server/ssr-request";

const endSession = createServerFn({ method: "GET" })
  .validator((search: { account: string | null; returnPath: string | null }) => search)
  .handler(async ({ data: { account, returnPath } }) => {
    const { landingUrl } = getAppServerConfig();
    const signedOut = landingUrl
      ? redirect({ href: landingUrl, reloadDocument: true })
      : redirect({ to: "/login", reloadDocument: true });
    const auth = await getAuth();
    if (!auth.user) {
      if (returnPath && !(landingUrl && returnPath === "/")) {
        const href = await getSignInUrl({ data: { returnPathname: returnPath } });
        throw redirect({ href, reloadDocument: true });
      }
      throw signedOut;
    }
    if (returnPath) throw redirect({ href: returnPath, reloadDocument: true });
    if (account && auth.user.id !== account) throw redirect({ to: "/", reloadDocument: true });
    // With no WorkOS session, an absolute returnTo makes signOut redirect to itself forever
    if (!auth.sessionId) throw signedOut;
    const request = requestFromServerHeaders();
    const signInUrl = request ? new URL("/login", resolveAuthRedirectUri(request)).href : undefined;
    await signOut({ data: { returnTo: landingUrl ?? signInUrl } });
  });

export const Route = createFileRoute("/end-session")({
  preload: false,
  loader: ({ location }) => {
    const search = new URLSearchParams(location.searchStr);
    const hasReturn = search.has("return");
    return endSession({
      data: {
        account: search.get("account"),
        returnPath: hasReturn ? (localPath(search.get("return")) ?? "/") : null,
      },
    });
  },
});
