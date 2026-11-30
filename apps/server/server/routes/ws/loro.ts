import { LORO_PING, SOCKET_PING_INTERVAL_MS } from "@meridian/contracts/protocol";
import { defineWebSocketHandler } from "nitro";
import { runWithEventCorrelation } from "../../domains/observability/index.js";
import type { LoroGatewayConnection } from "../../lib/loro-ws-handler.js";
import { getProcessEventSink } from "../../lib/observability.js";
import {
  resolveWsUpgradeAuth,
  type WsAuthenticatedUpgrade,
  type WsUpgradeAuthResult,
} from "../../lib/ws-upgrade-auth.js";

type LoroRoutePeer = {
  context?: WsUpgradeAuthResult;
  send(data: Uint8Array | string): void;
  close(code?: number, reason?: string): void;
  _loro?: LoroGatewayConnection;
  _ping?: ReturnType<typeof setInterval>;
};

function stopPinging(peer: LoroRoutePeer): void {
  clearInterval(peer._ping);
  delete peer._ping;
}

const traced = (peer: LoroRoutePeer, run: (context: WsAuthenticatedUpgrade) => void) => {
  const context = peer.context;
  if (context?.kind !== "authenticated") return;
  runWithEventCorrelation({ traceId: context.traceId }, () => run(context));
};

export default defineWebSocketHandler({
  async upgrade(request) {
    const auth = await resolveWsUpgradeAuth(request, {
      logPrefix: "ws-loro-route",
      eventSink: getProcessEventSink(),
    });
    return { context: auth };
  },
  open(peer) {
    const wsPeer = peer as unknown as LoroRoutePeer;
    if (wsPeer.context?.kind === "deferred-close") {
      wsPeer.close(wsPeer.context.close.code, wsPeer.context.close.reason);
      return;
    }
    traced(wsPeer, (context) => {
      wsPeer._loro = context.app.loroGateway.connect({
        userId: context.userId,
        traceId: context.traceId,
        send: (data) => wsPeer.send(data),
        close: (code, reason) => wsPeer.close(code, reason),
      });
      if (wsPeer._loro)
        wsPeer._ping = setInterval(() => wsPeer.send(LORO_PING), SOCKET_PING_INTERVAL_MS);
    });
  },
  message(peer, message) {
    const wsPeer = peer as unknown as LoroRoutePeer;
    traced(wsPeer, (context) =>
      context.app.loroGateway.message(wsPeer._loro, message.uint8Array()),
    );
  },
  close(peer) {
    const wsPeer = peer as unknown as LoroRoutePeer;
    stopPinging(wsPeer);
    traced(wsPeer, (context) => context.app.loroGateway.close(wsPeer._loro));
    delete wsPeer._loro;
  },
  error(peer) {
    const wsPeer = peer as unknown as LoroRoutePeer;
    stopPinging(wsPeer);
    traced(wsPeer, (context) => context.app.loroGateway.close(wsPeer._loro));
    delete wsPeer._loro;
  },
});
