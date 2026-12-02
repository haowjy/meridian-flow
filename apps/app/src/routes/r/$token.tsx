import { createFileRoute, useNavigate } from "@tanstack/react-router";
import { PublicOutputRoute } from "@/features/public-outputs/PublicOutputRoute";

export const Route = createFileRoute("/r/$token")({
  head: () => ({
    meta: [{ name: "referrer", content: "no-referrer" }],
  }),
  validateSearch: (search: Record<string, unknown>): { item?: string } => ({
    item: typeof search.item === "string" && search.item.length > 0 ? search.item : undefined,
  }),
  component: PublicReviewTokenPage,
});

function PublicReviewTokenPage() {
  const { token } = Route.useParams();
  const { item } = Route.useSearch();
  const navigate = useNavigate();

  return (
    <PublicOutputRoute
      slugOrToken={token}
      selectedItemKey={item ?? null}
      onSelectItem={(itemKey) => {
        void navigate({
          to: "/r/$token",
          params: { token },
          search: { item: itemKey },
        });
      }}
    />
  );
}
