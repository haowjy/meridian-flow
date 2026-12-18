import { createFileRoute } from "@tanstack/react-router";
import { WelcomeView } from "@/features/welcome/WelcomeView";

export const Route = createFileRoute("/_authenticated/welcome")({
  component: WelcomeView,
});
