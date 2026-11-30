import { createFileRoute } from "@tanstack/react-router";

declare const __MERIDIAN_RELEASE__: string;

export const Route = createFileRoute("/healthz")({
  server: {
    handlers: {
      GET: () =>
        new Response(
          JSON.stringify({ status: "ok", service: "app", release: __MERIDIAN_RELEASE__ }),
          {
            status: 200,
            headers: {
              "cache-control": "no-store",
              "content-type": "application/json; charset=utf-8",
            },
          },
        ),
    },
  },
});
