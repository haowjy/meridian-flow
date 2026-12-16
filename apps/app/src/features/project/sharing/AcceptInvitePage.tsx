import { Trans } from "@lingui/react/macro";
import { Link, useNavigate } from "@tanstack/react-router";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import { useState } from "react";
import { httpErrorStatus } from "@/client/api/http-client";
import { useAcceptSpaceInvite } from "@/client/query/useSpaceSharing";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { MeridianMark } from "@/components/app/MeridianMark";
import { Button } from "@/components/ui/button";
import { role } from "@/components/ui/roles";

type InviteErrorState = { kind: "invalid" } | { kind: "wrong-email" } | { kind: "other" } | null;

export function AcceptInvitePage({ token }: { token: string }) {
  const navigate = useNavigate();
  const { user } = useAuth();
  const acceptInvite = useAcceptSpaceInvite();
  const [errorState, setErrorState] = useState<InviteErrorState>(null);

  const handleAccept = () => {
    setErrorState(null);
    void acceptInvite.mutateAsync(token).then(
      ({ spaceId }) => {
        void navigate({
          to: "/spaces/$projectId/$",
          params: { projectId: spaceId, _splat: "chats" },
          replace: true,
        });
      },
      (error) => {
        const status = httpErrorStatus(error);
        if (status === 404) {
          setErrorState({ kind: "invalid" });
        } else if (status === 403) {
          setErrorState({ kind: "wrong-email" });
        } else {
          setErrorState({ kind: "other" });
        }
      },
    );
  };

  return (
    <main className="grid h-full place-items-center bg-chrome px-4 py-10 text-foreground">
      <div className="w-full max-w-sm rounded-xl border border-border bg-paper p-6 shadow-raise">
        <div className="flex flex-col items-center text-center">
          <MeridianMark className="size-8" />
          <h1 className={`mt-3 ${role.sectionHeading}`}>
            <Trans>Join space</Trans>
          </h1>

          {errorState?.kind === "invalid" ? (
            <>
              <p className="mt-2 text-sm text-muted-foreground">
                <Trans>This invite link is no longer valid.</Trans>
              </p>
              <Button asChild variant="outline" size="sm" className="mt-5 w-full">
                <Link to="/">
                  <Trans>Go to spaces</Trans>
                </Link>
              </Button>
            </>
          ) : errorState?.kind === "wrong-email" ? (
            <>
              <p className="mt-2 text-sm text-muted-foreground">
                <Trans>This invite was sent to a different email address.</Trans>
              </p>
              {user?.email ? (
                <p className="mt-1 text-xs text-muted-foreground">{user.email}</p>
              ) : null}
              <Button asChild variant="outline" size="sm" className="mt-5 w-full">
                <Link to="/">
                  <Trans>Go to spaces</Trans>
                </Link>
              </Button>
            </>
          ) : (
            <>
              {errorState?.kind === "other" ? (
                <div className="mt-4 w-full text-left">
                  <InlineErrorRow
                    message={<Trans>Couldn’t accept invite.</Trans>}
                    onRetry={handleAccept}
                  />
                </div>
              ) : null}
              <div className="mt-5 flex w-full flex-col gap-2">
                <Button
                  type="button"
                  onClick={handleAccept}
                  disabled={acceptInvite.isPending}
                  className="w-full"
                >
                  {acceptInvite.isPending ? <Trans>Joining…</Trans> : <Trans>Accept invite</Trans>}
                </Button>
                <Button asChild variant="quiet" size="sm" className="w-full">
                  <Link to="/">
                    <Trans>Go to spaces</Trans>
                  </Link>
                </Button>
              </div>
            </>
          )}
        </div>
      </div>
    </main>
  );
}
