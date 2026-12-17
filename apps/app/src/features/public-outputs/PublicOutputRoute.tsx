import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import type { PublicOutput } from "@meridian/contracts/outputs";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { Download, Menu, MessageSquare, Rss } from "lucide-react";
import { useEffect, useState } from "react";
import { httpErrorStatus } from "@/client/api/http-client";
import {
  getPublicOutput,
  publicOutputBundleUrl,
  publicOutputRssUrl,
} from "@/client/api/public-outputs-api";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { MeridianMark } from "@/components/app/MeridianMark";
import { Button } from "@/components/ui/button";
import { Chip } from "@/components/ui/chip";
import { IconButton } from "@/components/ui/icon-button";
import { ReadOnlyViewerFrame } from "@/features/project/context/viewers/ReadOnlyViewerFrame";
import { EditorialReader } from "./EditorialReader";
import { VideoExportView } from "./VideoExportView";

type LoadState =
  | { status: "loading" }
  | { status: "unavailable" }
  | { status: "error" }
  | { status: "ready"; data: PublicOutput };

export function PublicOutputRoute({
  slugOrToken,
  selectedItemKey,
  onSelectItem,
}: {
  slugOrToken: string;
  selectedItemKey: string | null;
  onSelectItem: (itemKey: string) => void;
}) {
  const { user } = useAuth();
  const isSignedIn = Boolean(user);

  const [state, setState] = useState<LoadState>({ status: "loading" });
  const [reloadSeq, setReloadSeq] = useState(0);

  const [mobileNavOpen, setMobileNavOpen] = useState(false);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [openCommentsCount, setOpenCommentsCount] = useState(0);

  useEffect(() => {
    const controller = new AbortController();
    setState({ status: "loading" });
    void getPublicOutput(slugOrToken, { signal: controller.signal })
      .then((data) => {
        setState({ status: "ready", data });
      })
      .catch((error) => {
        if (controller.signal.aborted) return;
        const status = httpErrorStatus(error);
        if (status === 404 || status === 410 || status === 403) {
          setState({ status: "unavailable" });
        } else {
          console.warn("Failed to load public output", error);
          setState({ status: "error" });
        }
      });
    return () => controller.abort();
  }, [slugOrToken, reloadSeq]);

  if (state.status === "loading") {
    return (
      <main className="grid h-svh place-items-center bg-chrome p-6">
        <div className="flex flex-col items-center gap-3 text-muted-foreground">
          <MeridianMark className="size-7 text-primary" />
          <span className="text-sm">
            <Trans>Loading…</Trans>
          </span>
        </div>
      </main>
    );
  }

  if (state.status === "unavailable") {
    return (
      <main className="h-svh">
        <ReadOnlyViewerFrame>
          <div className="grid h-full place-items-center p-6 text-center">
            <div className="flex flex-col items-center gap-3">
              <MeridianMark className="size-7 text-muted-foreground" />
              <p className="text-sm text-muted-foreground">
                <Trans>This link isn't available.</Trans>
              </p>
            </div>
          </div>
        </ReadOnlyViewerFrame>
      </main>
    );
  }

  if (state.status === "error") {
    return (
      <main className="h-svh">
        <ReadOnlyViewerFrame>
          <div className="grid h-full place-items-center p-6">
            <InlineErrorRow
              message={t`Couldn't open this page.`}
              onRetry={() => setReloadSeq((n) => n + 1)}
            />
          </div>
        </ReadOnlyViewerFrame>
      </main>
    );
  }

  const publicOutput = state.data;
  const kind = publicOutput.output.kind;
  const isEditorial = kind === "review" || kind === "serial" || kind === "blog";

  return (
    <main className="flex h-svh max-h-svh flex-col overflow-hidden bg-chrome">
      <header className="flex h-12 shrink-0 items-center justify-between gap-3 border-b border-border-subtle bg-chrome px-4">
        <div className="flex min-w-0 items-center gap-2.5">
          <IconButton
            size="xs"
            label={t`Contents`}
            onClick={() => setMobileNavOpen(true)}
            className="lg:hidden"
          >
            <Menu aria-hidden />
          </IconButton>
          <MeridianMark className="size-5 shrink-0 text-primary" />
          <span className="truncate text-sm font-semibold text-foreground">
            {publicOutput.output.title}
          </span>
        </div>

        <div className="flex shrink-0 items-center gap-2">
          {publicOutput.capabilities.rss ? (
            <Button asChild size="xs" variant="quiet">
              <a
                href={publicOutputRssUrl(slugOrToken)}
                target="_blank"
                rel="noopener noreferrer"
                referrerPolicy="no-referrer"
                aria-label={t`RSS feed`}
              >
                <Rss className="size-3.5" aria-hidden />
                <span className="hidden sm:inline">RSS</span>
              </a>
            </Button>
          ) : null}

          {kind === "video-export" ? (
            <Button asChild size="xs" variant="outline">
              <a href={publicOutputBundleUrl(slugOrToken)} download referrerPolicy="no-referrer">
                <Download className="size-3.5" aria-hidden />
                <Trans>Download ZIP</Trans>
              </a>
            </Button>
          ) : null}

          {isEditorial && publicOutput.capabilities.comments ? (
            <Button
              type="button"
              size="xs"
              variant={commentsOpen ? "secondary" : "quiet"}
              aria-pressed={commentsOpen}
              onClick={() => setCommentsOpen((open) => !open)}
            >
              <MessageSquare className="size-3.5" aria-hidden />
              <Trans>Comments</Trans>
              {openCommentsCount > 0 ? (
                <Chip kind="count" tone="neutral">
                  {openCommentsCount}
                </Chip>
              ) : null}
            </Button>
          ) : null}
        </div>
      </header>

      {isEditorial ? (
        <EditorialReader
          slugOrToken={slugOrToken}
          publicOutput={publicOutput}
          selectedItemKey={selectedItemKey}
          onSelectItem={onSelectItem}
          isSignedIn={isSignedIn}
          mobileNavOpen={mobileNavOpen}
          onMobileNavOpenChange={setMobileNavOpen}
          commentsOpen={commentsOpen}
          onCommentsOpenChange={setCommentsOpen}
          onOpenCommentsCountChange={setOpenCommentsCount}
        />
      ) : (
        <VideoExportView
          slugOrToken={slugOrToken}
          publicOutput={publicOutput}
          selectedItemKey={selectedItemKey}
          onSelectItem={onSelectItem}
          mobileNavOpen={mobileNavOpen}
          onMobileNavOpenChange={setMobileNavOpen}
        />
      )}
    </main>
  );
}
