import { defineServerEntry } from "nitro";

export default defineServerEntry({
  // Bun closes a connection after 10 quiet seconds, even mid-response; Node never did, and the SSE heartbeat (25 s) and slow handlers rely on that
  bun: { idleTimeout: 0 },
});
