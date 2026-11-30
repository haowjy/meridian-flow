import { createFileRoute } from "@tanstack/react-router";
import { SupportPage } from "~/features/legal/SupportPage";
import { pageHead } from "~/utils/seo";

export const Route = createFileRoute("/support")({
  head: () =>
    pageHead({
      path: "/support",
      title: "Meridian Flow support",
      description: "How to reach Meridian Flow about a problem, billing, or deleting your account.",
    }),
  component: SupportPage,
});
