import { createFileRoute } from "@tanstack/react-router";
import { TermsOfService } from "~/features/legal/TermsOfService";
import { pageHead } from "~/utils/seo";

export const Route = createFileRoute("/terms")({
  head: () =>
    pageHead({
      path: "/terms",
      title: "Meridian Flow terms of service",
      description:
        "The agreement for using Meridian Flow: your writing, AI output, plans and payment.",
    }),
  component: TermsOfService,
});
