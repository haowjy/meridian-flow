import { Trans } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";

export function LoadFailure({
  error,
  title = <Trans>Couldn’t open this page</Trans>,
}: {
  error: unknown;
  title?: ReactNode;
}) {
  const router = useRouter();
  useEffect(() => {
    console.error(error);
  }, [error]);
  return (
    <main className="grid h-full place-items-center bg-background px-6 text-foreground">
      <div className="flex flex-col items-center gap-4 text-center" role="alert">
        <h1 className={role.sectionHeading}>{title}</h1>
        <div className="flex gap-2">
          <Button variant="outline" onClick={() => void router.invalidate()}>
            <Trans>Retry</Trans>
          </Button>
          {/* Retry can't recover a code chunk that a newer release replaced; a reload can. */}
          <Button variant="ghost" onClick={() => window.location.reload()}>
            <Trans>Reload page</Trans>
          </Button>
        </div>
      </div>
    </main>
  );
}
