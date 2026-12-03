import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PublicOutputRoute } from "@/features/public-outputs/PublicOutputRoute";

export const Route = createFileRoute("/o/$slugOrToken")({
  head: () => ({
    meta: [{ name: "referrer", content: "no-referrer" }],
  }),
  validateSearch: (search: Record<string, unknown>): { item?: string } => ({
    item: typeof search.item === "string" && search.item.length > 0 ? search.item : undefined,
  }),
  component: PublicOutputSlugPage,
});

function PublicOutputSlugPage() {
  const { slugOrToken } = Route.useParams();
  const { item } = Route.useSearch();
  const navigate = useNavigate();

  return (
    <PublicOutputRoute
      slugOrToken={slugOrToken}
      selectedItemKey={item ?? null}
      onSelectItem={(itemKey) => {
        void navigate({
          to: "/o/$slugOrToken",
          params: { slugOrToken },
          search: { item: itemKey },
        });
      }}
    />
  );
}
