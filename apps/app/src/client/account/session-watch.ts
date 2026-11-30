import { useEffect } from "react";
import { readAuthEpoch } from "@/core/account-sign-outs";
import { endAccountsExcept } from "@/core/editor/local-document-copies";
import { checkSession } from "@/server/session-check";

/**
 * Checks, on reconnect and on refocus while online, that the session still exists, and leaves
 * through `/logout` only when the server says it is gone. An outage at the sign-in provider or a
 * failed request says nothing about the session: the loaded app stays and the next event checks again.
 */
export function useSessionCheckOnReconnect(): void {
  useEffect(() => {
    let active = true;
    let checking = false;
    const check = async () => {
      if (checking || !navigator.onLine || document.visibilityState !== "visible") return;
      checking = true;
      try {
        const session = await checkSession();
        if (active && session === "signed-out") {
          const here = `${window.location.pathname}${window.location.search}`;
          window.location.assign(`/logout?${new URLSearchParams({ return: here })}`);
        }
      } catch {
        // Offline or a server error: the next online or focus event checks again.
      } finally {
        checking = false;
      }
    };
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      active = false;
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
}

/** Deletes every local copy when the session is confirmed gone, for pages a signed-out visit lands on. */
export function useSignedOutCopyCleanup(signedOut: boolean): void {
  useEffect(() => {
    if (!signedOut || window.location.pathname === "/logout") return;
    let active = true;
    void (async () => {
      const epochBefore = readAuthEpoch();
      if ((await checkSession()) !== "signed-out") return;
      if (!active || readAuthEpoch() !== epochBefore) return;
      if (!(await endAccountsExcept(null)) && active && readAuthEpoch() === epochBefore) {
        const here = `${window.location.pathname}${window.location.search}`;
        window.location.replace(`/logout?${new URLSearchParams({ return: here })}`);
      }
    })().catch((error: unknown) => reportError(error));
    return () => {
      active = false;
    };
  }, [signedOut]);
}
