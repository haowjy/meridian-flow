import { createFileRoute } from "@tanstack/react-router";
import { OutputsPage } from "@/features/outputs/OutputsPage";

export const Route = createFileRoute("/_authenticated/spaces/$projectId_/outputs")({
  component: OutputsRouteComponent,
});

function OutputsRouteComponent() {
  const { projectId } = Route.useParams();
  return <OutputsPage projectId={projectId} />;
}
