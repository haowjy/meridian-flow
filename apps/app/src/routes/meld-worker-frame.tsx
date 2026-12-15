import { createFileRoute } from "@tanstack/react-router";

const DIP_FRAME_HTML = `<!doctype html>
<html>
<head><meta charset="utf-8"><title>MELD Worker Frame</title></head>
<body>
<script>
(() => {
  let worker = null;
  const origin = window.location.origin;

  window.addEventListener("message", (event) => {
    if (event.origin !== origin) return;
    const data = event.data;
    if (!data || typeof data !== "object") return;

    if (data.type === "probe") {
      const reply = { type: "meld-dip-probe", crossOriginIsolated: Boolean(self.crossOriginIsolated) };
      if (event.ports && event.ports[0]) {
        event.ports[0].postMessage(reply);
      } else {
        window.parent.postMessage(reply, origin);
      }
      return;
    }

    if (data.type === "terminate") {
      if (worker) {
        worker.terminate();
        worker = null;
      }
      return;
    }

    if (data.type === "spawn" && typeof data.workerUrl === "string" && event.ports && event.ports[0]) {
      let resolved;
      try {
        resolved = new URL(data.workerUrl, origin);
      } catch {
        return;
      }
      if (resolved.origin !== origin) return;
      if (worker) {
        worker.terminate();
        worker = null;
      }
      worker = new Worker(resolved.href, { type: "module" });
      worker.onerror = (err) => {
        window.parent.postMessage(
          { type: "meld-dip-worker-error", message: err.message || "Worker error" },
          origin,
        );
      };
      worker.postMessage({ type: "attach-port" }, [event.ports[0]]);
    }
  });

  if (window.parent && window.parent !== window) {
    window.parent.postMessage(
      { type: "meld-dip-ready", crossOriginIsolated: Boolean(self.crossOriginIsolated) },
      origin,
    );
  }
})();
</script>
</body>
</html>`;

export const Route = createFileRoute("/meld-worker-frame")({
  server: {
    handlers: {
      GET: () =>
        new Response(DIP_FRAME_HTML, {
          status: 200,
          headers: {
            "content-type": "text/html; charset=utf-8",
            "document-isolation-policy": "isolate-and-credentialless",
            "cache-control": "public, max-age=3600",
          },
        }),
    },
  },
});
