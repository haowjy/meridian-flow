import { Trans } from "@lingui/react/macro";
import { useRouter } from "@tanstack/react-router";
import { type ReactNode, useEffect } from "react";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";
import { cn } from "@/lib/utils";

export function SurfaceLoadFailure({
  title,
  onRetry,
  headingLevel = "p",
  className,
}: {
  title: ReactNode;
  onRetry: () => void;
  headingLevel?: "h1" | "p";
  className?: string;
}) {
  const Heading = headingLevel;
  return (
    <div className={cn("grid h-full place-items-center px-6 text-foreground", className)}>
      <div className="flex flex-col items-center gap-4 text-center" role="alert">
        <Heading className={role.sectionHeading}>{title}</Heading>
        <div className="flex gap-2">
          <Button type="button" variant="outline" onClick={onRetry}>
            <Trans>Retry</Trans>
          </Button>
          {/* Retry can't recover a code chunk that a newer release replaced; a reload can. */}
          <Button type="button" variant="ghost" onClick={() => window.location.reload()}>
            <Trans>Reload page</Trans>
          </Button>
        </div>
      </div>
    </div>
  );
}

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
    <main className="h-full bg-background">
      <SurfaceLoadFailure
        title={title}
        headingLevel="h1"
        onRetry={() => void router.invalidate()}
      />
    </main>
  );
}
