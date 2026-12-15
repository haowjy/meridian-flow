import { Trans } from "@lingui/react/macro";
import { ImageIcon, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { loadRemoteImage, useRemoteImageStatus } from "./remote-image";

export function RemoteImagePlaceholder({ address, alt }: { address: string; alt: string }) {
  const status = useRemoteImageStatus(address);
  const loading = status?.kind === "loading";
  return (
    <span className="inline-flex max-w-full flex-col items-start gap-2 rounded-md border border-border-subtle border-dashed bg-ink-fill p-3 align-top text-muted-foreground text-sm">
      <span className="flex min-w-0 max-w-full items-start gap-2">
        <ImageIcon className="mt-0.5 size-4 shrink-0" aria-hidden />
        <span className="flex min-w-0 flex-col gap-0.5">
          {alt ? <span className="break-words text-foreground">{alt}</span> : null}
          <span className="break-all text-xs" data-remote-image-address>
            {address}
          </span>
        </span>
      </span>
      {status?.kind === "failed" ? (
        <span className="text-destructive text-xs" role="alert">
          <Trans>Couldn't load image</Trans>
        </span>
      ) : null}
      <Button
        type="button"
        variant="outline"
        size="xs"
        disabled={loading}
        aria-busy={loading || undefined}
        onClick={() => void loadRemoteImage(address)}
      >
        <span className="inline-grid place-items-center">
          <span className={cn("col-start-1 row-start-1", loading && "opacity-0")}>
            <Trans>Load image</Trans>
          </span>
          {loading ? (
            <Loader2 className="col-start-1 row-start-1 motion-safe:animate-spin" aria-hidden />
          ) : null}
        </span>
      </Button>
    </span>
  );
}
