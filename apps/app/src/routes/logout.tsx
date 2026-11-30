import { t } from "@lingui/core/macro";
import { createFileRoute } from "@tanstack/react-router";
import { useEffect, useState } from "react";
import {
  AccountLifetime,
  SIGN_OUT_FAILURE,
  SignOutIncomplete,
} from "@/client/account/account-lifetime";
import { getAuthMe } from "@/client/api/auth-api";
import { httpErrorStatus } from "@/client/api/http-client";
import { Button } from "@/components/ui/button";
import { readAuthEpoch } from "@/core/account-sign-outs";
import { endAccountsExcept } from "@/core/editor/local-document-copies";
import { localPath } from "@/lib/local-path";
import { checkSession } from "@/server/session-check";

/**
 * With no `return`, the writer chose to sign out. With one, a page found the session gone: this
 * only deletes copies and never ends a session, so a sign-in made meanwhile in another tab lives.
 */
export const Route = createFileRoute("/logout")({
  ssr: false,
  preload: false,
  validateSearch: (search: Record<string, unknown>): { return?: string } => ({
    return: "return" in search ? (localPath(search.return) ?? "/") : undefined,
  }),
  component: Logout,
});

function Logout() {
  const returnPath = Route.useSearch().return;
  const [failed, setFailed] = useState(false);
  const [signOut] = useState(() => signOutOfThisBrowser(setFailed, returnPath));
  useEffect(() => void signOut(), [signOut]);

  return (
    <main className="grid min-h-svh place-items-center bg-background text-foreground">
      <div className="flex flex-col items-center gap-3" role={failed ? "alert" : "status"}>
        <p>{failed ? t`Couldn't log out` : t`Logging out…`}</p>
        {failed ? (
          <Button variant="outline" onClick={() => void signOut()}>
            {t`Retry`}
          </Button>
        ) : null}
      </div>
    </main>
  );
}

function signOutOfThisBrowser(
  setFailed: (failed: boolean) => void,
  returnPath: string | undefined,
): () => Promise<void> {
  let lifetime: AccountLifetime | null = null;
  let running = false;
  return async () => {
    if (running) return;
    running = true;
    setFailed(false);
    try {
      const me = await signedInAccount();
      if (me && returnPath) return window.location.replace(returnPath);
      if (!me) {
        const epochBefore = readAuthEpoch();
        // `/api/auth/me` answers 401 for a refresh the provider failed to serve as well.
        const session = await checkSession();
        if (session === "authenticated") return window.location.replace(returnPath ?? "/");
        if (session === "unavailable") throw new Error("Session check unavailable");
        if (readAuthEpoch() !== epochBefore) return window.location.replace(returnPath ?? "/");
        if (!(await endAccountsExcept(null))) throw new SignOutIncomplete("copies");
        const end = returnPath ? `?${new URLSearchParams({ return: returnPath })}` : "";
        return window.location.replace(`/end-session${end}`);
      }
      lifetime ??= new AccountLifetime(me.userId, me.externalId);
      window.location.replace(await lifetime.clearForSignOut());
    } catch (error) {
      if (!(error instanceof SignOutIncomplete)) reportError(error);
      console.warn(`[failure] ${SIGN_OUT_FAILURE}`, error);
      running = false;
      setFailed(true);
    }
  };
}

async function signedInAccount() {
  try {
    return (await getAuthMe()).user;
  } catch (error) {
    if (httpErrorStatus(error) === 401) return null;
    throw error;
  }
}
