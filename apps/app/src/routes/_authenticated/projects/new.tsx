import { createFileRoute, redirect } from "@tanstack/react-router";

export const Route = createFileRoute("/_authenticated/projects/new")({
  validateSearch: (search: Record<string, unknown>): { book?: string } =>
    search.book == null ? {} : { book: String(search.book) },
  beforeLoad: ({ search }) => {
    throw redirect({ to: "/spaces/new", search, replace: true });
  },
});
