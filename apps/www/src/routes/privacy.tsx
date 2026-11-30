import { createFileRoute } from "@tanstack/react-router";
import { PrivacyPolicy } from "~/features/legal/PrivacyPolicy";
import { pageHead } from "~/utils/seo";

export const Route = createFileRoute("/privacy")({
  head: () =>
    pageHead({
      path: "/privacy",
      title: "Meridian Flow privacy policy",
      description: "What Meridian Flow collects, who handles it, and how to have it deleted.",
    }),
  component: PrivacyPolicy,
});
