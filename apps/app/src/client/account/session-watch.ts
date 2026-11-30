import { getAuthAction } from "@workos/authkit-tanstack-react-start/client";
import { useEffect } from "react";

/**
 * Checks, on reconnect and on refocus while online, that the session still exists, and leaves
 * through `/logout` when it is definitively gone. A failed check (offline, timeout, 5xx) says
 * nothing about the session: the loaded app stays and the next event checks again.
 */
export function useSessionCheckOnReconnect(): void {
  useEffect(() => {
    let checking = false;
    const check = async () => {
      if (checking || !navigator.onLine || document.visibilityState !== "visible") return;
      checking = true;
      try {
        if (!(await signedIn())) window.location.assign("/logout");
      } catch {
        // Transient: retried on the next online or focus event.
      } finally {
        checking = false;
      }
    };
    window.addEventListener("online", check);
    window.addEventListener("focus", check);
    document.addEventListener("visibilitychange", check);
    return () => {
      window.removeEventListener("online", check);
      window.removeEventListener("focus", check);
      document.removeEventListener("visibilitychange", check);
    };
  }, []);
}

async function signedIn(): Promise<boolean> {
  const auth = await getAuthAction();
  return "user" in auth && auth.user !== null;
}
