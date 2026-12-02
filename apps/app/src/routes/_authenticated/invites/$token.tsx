import { createFileRoute } from "@tanstack/react-router";
import { AcceptInvitePage } from "@/features/project/sharing/AcceptInvitePage";

export const Route = createFileRoute("/_authenticated/invites/$token")({
  component: InviteRoute,
});

function InviteRoute() {
  const { token } = Route.useParams();
  return <AcceptInvitePage token={token} />;
}
