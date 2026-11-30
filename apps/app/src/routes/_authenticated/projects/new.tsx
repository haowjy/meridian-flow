import { createFileRoute } from "@tanstack/react-router";
import { NewProjectView } from "@/features/home/NewProjectView";

export const Route = createFileRoute("/_authenticated/projects/new")({
  validateSearch: (search: Record<string, unknown>): { book?: string } =>
    search.book == null ? {} : { book: String(search.book) },
  component: NewProjectRoute,
});

function NewProjectRoute() {
  const { book } = Route.useSearch();
  return <NewProjectView initialName={book} />;
}
