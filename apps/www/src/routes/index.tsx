import { createFileRoute } from "@tanstack/react-router";
import { LandingPage } from "~/features/landing/LandingPage";
import { SITE } from "~/utils/seo";

const appOrigin =
  import.meta.env.MERIDIAN_APP_ORIGIN ||
  (import.meta.env.DEV ? "http://localhost:20000" : "https://studio.meridian-flow.com");

export const Route = createFileRoute("/")({
  head: () => ({
    meta: [{ property: "og:url", content: SITE }],
    links: [{ rel: "canonical", href: SITE }],
    scripts: [
      {
        type: "application/ld+json",
        children: JSON.stringify({
          "@context": "https://schema.org",
          "@type": "SoftwareApplication",
          name: "Meridian Flow",
          url: SITE,
          applicationCategory: "WritingApplication",
          operatingSystem: "Web",
          description:
            "Build a world. Bring it to life with a team of agents. AI writing app for serial storytellers.",
        }),
      },
      {
        children:
          "if(!matchMedia('(prefers-reduced-motion: reduce)').matches){const h=document.documentElement;h.classList.add('cine');setTimeout(()=>{if(!h.classList.contains('film-ready'))h.classList.remove('cine')},6000)}",
      },
    ],
  }),
  component: HomeComponent,
});

function HomeComponent() {
  return <LandingPage appOrigin={appOrigin} />;
}
