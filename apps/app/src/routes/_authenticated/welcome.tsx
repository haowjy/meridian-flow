import { createFileRoute } from "@tanstack/react-router";
import { WelcomeView } from "@/features/welcome/WelcomeView";

export const Route = createFileRoute("/_authenticated/welcome")({
  // The draft lives in sessionStorage: rendering on the server would paint question one first.
  ssr: false,
  component: WelcomeView,
});
