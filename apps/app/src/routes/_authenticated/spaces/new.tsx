import { createFileRoute } from "@tanstack/react-router";
import { NewProjectView } from "@/features/home/NewProjectView";

export const Route = createFileRoute("/_authenticated/spaces/new")({
  validateSearch: (search: Record<string, unknown>): { book?: string } =>
    search.book == null ? {} : { book: String(search.book) },
  component: NewSpaceRoute,
});

function NewSpaceRoute() {
  const { book } = Route.useSearch();
  return <NewProjectView initialName={book} />;
}
