import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { ThreadId } from "@meridian/contracts/runtime";
import { ProtocolError } from "@modelcontextprotocol/server";
import type { EventSubscription, EventSubscriptionStore } from "../../../domains/mcp/index.js";
import {
  type EventSink,
  emitEvent,
  unknownToEventPayload,
} from "../../../domains/observability/index.js";
import { addressRefusal } from "../../mcp-client.js";
import { publicFetch } from "../../public-address-dispatcher.js";
import type { Authorized } from "../auth.js";
import {
  chatArguments,
  INBOX_EVENT_NAME,
  inboxOccurrence,
  parseCursor,
  type WaitingReader,
  waitingAfter,
} from "./inbox-event.js";

type ConnectedAppAuth = Extract<Authorized, { kind: "connectedApp" }>;

const INVALID_PARAMS = -32602;
const NOT_FOUND = -32023;
// ChatGPT's code for a failed callback; the final spec allocates -32027, and ChatGPT is the only
// webhook client Flow serves.
const CALLBACK_ENDPOINT_ERROR = -32015;

const MIN_TTL_MS = 60_000;
const MAX_TTL_MS = 24 * 60 * 60_000;
const CALLBACK_TIMEOUT_MS = 5_000;
// ChatGPT's contract: each event retried on its own with exponential backoff, 3–5 attempts over
// 10–15 minutes. Five attempts here, the last about 14.5 minutes after the first.
const RETRY_DELAYS_MS = [30_000, 120_000, 240_000, 480_000];
const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;
const retryDelay = (failedAttempts: number) =>
  RETRY_DELAYS_MS[Math.min(failedAttempts, RETRY_DELAYS_MS.length) - 1] ?? 0;
const CLAIM_LIMIT = 50;
// A claim sends at most this many items, so it ends (each POST times out at 5 s) well inside its
// lease; what is left is due again at once.
const ITEMS_PER_CLAIM = 10;
const CLAIM_LEASE_MS = 120_000;

export interface SubscribeParams {
  name: string;
  arguments?: Record<string, unknown>;
  delivery: { mode?: string; url: string; secret?: string };
  cursor?: string | null;
  ttlMs?: number | null;
}

export interface Webhooks {
  subscribe(
    auth: ConnectedAppAuth,
    params: SubscribeParams,
    resolveChat: (chat: unknown) => Promise<{ chat: string; threadId: ThreadId }>,
  ): Promise<Record<string, unknown>>;
  unsubscribe(
    auth: ConnectedAppAuth,
    params: Omit<SubscribeParams, "cursor" | "ttlMs">,
  ): Promise<void>;
  /** Marks this chat's subscriptions due and delivers what is due. */
  ring(threadId: ThreadId): Promise<void>;
  /** Drops expired subscriptions, marks ones left behind due, and delivers what is due. */
  sweep(): Promise<number>;
}

export function createWebhooks(deps: {
  store: EventSubscriptionStore;
  selectPending: WaitingReader;
  eventSink: EventSink;
  track: (work: Promise<unknown>, name: string) => void;
  /** Whether the subscription may still be told about its chat; checked before every POST. */
  allowed(subscription: EventSubscription): Promise<boolean>;
  /** Local development only: accept http callbacks on loopback, for a receiver on this machine. */
  allowLoopbackCallbacks: boolean;
}): Webhooks {
  function callbackUrl(raw: string): URL {
    let url: URL;
    try {
      url = new URL(raw);
    } catch {
      throw new ProtocolError(INVALID_PARAMS, "delivery.url is not a URL.");
    }
    if (deps.allowLoopbackCallbacks && isLoopback(url)) return url;
    const refusal = addressRefusal(url);
    if (refusal) throw new ProtocolError(INVALID_PARAMS, refusal);
    return url;
  }

  async function post(
    subscriptionId: string,
    url: string,
    secret: string,
    webhookId: string,
    body: string,
  ) {
    const target = new URL(url);
    const timestamp = Math.floor(Date.now() / 1000).toString();
    const init = {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "webhook-id": webhookId,
        "webhook-timestamp": timestamp,
        "webhook-signature": sign(secret, webhookId, timestamp, body),
        "x-mcp-subscription-id": subscriptionId,
      },
      body,
      signal: AbortSignal.timeout(CALLBACK_TIMEOUT_MS),
    };
    if (deps.allowLoopbackCallbacks && isLoopback(target))
      return fetch(target, { ...init, redirect: "manual" });
    return publicFetch(target, CALLBACK_FETCH, init);
  }

  async function verify(subscriptionId: string, url: string, secret: string) {
    const challenge = randomBytes(24).toString("base64url");
    const body = JSON.stringify({ type: "verification", challenge });
    let echoed: unknown;
    try {
      const response = await post(
        subscriptionId,
        url,
        secret,
        `msg_verification_${randomBytes(12).toString("hex")}`,
        body,
      );
      if (!response.ok) {
        await response.body?.cancel();
        throw new Error(`HTTP ${response.status}`);
      }
      echoed = ((await response.json()) as { challenge?: unknown }).challenge;
    } catch (error) {
      throw new ProtocolError(
        CALLBACK_ENDPOINT_ERROR,
        `The callback did not answer Flow's verification: ${error instanceof Error ? error.message : String(error)}`,
      );
    }
    const echoedBuf = typeof echoed === "string" ? Buffer.from(echoed, "utf8") : null;
    const challengeBuf = Buffer.from(challenge, "utf8");
    if (
      !echoedBuf ||
      echoedBuf.length !== challengeBuf.length ||
      !timingSafeEqual(echoedBuf, challengeBuf)
    )
      throw new ProtocolError(
        CALLBACK_ENDPOINT_ERROR,
        "The callback did not echo Flow's verification challenge.",
      );
  }

  /** Delivers one claimed subscription; true when it sent or gave up on an item. */
  async function deliver(subscription: EventSubscription): Promise<boolean> {
    const chat = String(subscription.arguments.chat ?? "");
    const waiting = await waitingAfter(
      deps.selectPending,
      subscription.threadId,
      subscription.notifiedSeq,
    );
    let failedAttempts = subscription.failedAttempts;
    let progressed = false;
    for (const message of waiting.slice(0, ITEMS_PER_CLAIM)) {
      if (!(await deps.allowed(subscription))) {
        await deps.store.remove(subscription.id);
        return progressed;
      }
      const occurrence = inboxOccurrence(chat, message);
      let status: number;
      try {
        // webhook-id is the eventId: ChatGPT requires it, and receivers deduplicate on it.
        const response = await post(
          subscription.id,
          subscription.callbackUrl,
          subscription.secret,
          occurrence.eventId,
          JSON.stringify(occurrence),
        );
        status = response.status;
        await response.body?.cancel();
      } catch {
        status = 0;
      }
      failedAttempts += 1;
      const delivered = status >= 200 && status < 300;
      // 410 and 413 are never retried; an item that keeps failing is given up on. Either way it
      // still waits for the chat's next tool call.
      if (delivered || status === 410 || status === 413 || failedAttempts >= MAX_ATTEMPTS) {
        await deps.store.advance(subscription, message.seq);
        failedAttempts = 0;
        progressed = true;
        if (delivered) continue;
        break;
      }
      await deps.store.release(subscription, {
        failedAttempts,
        delayMs: retryDelay(failedAttempts),
      });
      return progressed;
    }
    await deps.store.release(subscription, null);
    return progressed;
  }

  function reportFailure(threadId: ThreadId, subscriptionId: string | null, error: unknown) {
    emitEvent(deps.eventSink, {
      level: "warn",
      source: "mcp.events",
      name: "webhook.failed",
      correlation: { threadId },
      payload: { subscriptionId, ...unknownToEventPayload(error) },
    });
  }

  /**
   * Delivers every due subscription this process can claim. One whose delivery threw backs off like
   * a failed POST, so one that always throws is tried every 8 minutes until it expires (a day at
   * most), not claimed in a loop; a process that dies leaves its lease to expire.
   */
  async function drain(): Promise<number> {
    let delivered = 0;
    for (;;) {
      const claimed = await deps.store.claimDue(CLAIM_LIMIT, CLAIM_LEASE_MS);
      delivered += claimed.length;
      const progressed = await Promise.all(
        claimed.map((subscription) =>
          deliver(subscription).catch(async (error) => {
            reportFailure(subscription.threadId, subscription.id, error);
            const failedAttempts = subscription.failedAttempts + 1;
            await deps.store.release(subscription, {
              failedAttempts,
              delayMs: retryDelay(failedAttempts),
            });
            return false;
          }),
        ),
      );
      if (!progressed.some(Boolean)) return delivered;
    }
  }

  return {
    async subscribe(auth, params, resolveChat) {
      if (params.name !== INBOX_EVENT_NAME)
        throw new ProtocolError(NOT_FOUND, `Unknown event: ${params.name}.`);
      if (params.delivery.mode !== undefined && params.delivery.mode !== "webhook")
        throw new ProtocolError(INVALID_PARAMS, "events/subscribe is for webhook delivery only.");
      const secret = params.delivery.secret ?? "";
      if (!isWebhookSecret(secret))
        throw new ProtocolError(
          INVALID_PARAMS,
          "delivery.secret must be whsec_ followed by base64 of 24 to 64 random bytes.",
        );
      const url = callbackUrl(params.delivery.url).toString();
      const { chat, threadId } = await resolveChat(chatArguments(params.arguments).chat);
      const args = { chat };
      const id = subscriptionId(auth, url, params.name, args);
      if (!(await deps.store.hasVerifiedCallback(auth.connectedAppId, url)))
        await verify(id, url, secret);
      const ttlMs =
        typeof params.ttlMs === "number"
          ? Math.min(MAX_TTL_MS, Math.max(MIN_TTL_MS, params.ttlMs))
          : MAX_TTL_MS;
      const refreshBefore = new Date(Date.now() + ttlMs);
      const { notifiedSeq } = await deps.store.upsert({
        id,
        connectedAppId: auth.connectedAppId,
        grantSid: auth.grantSid,
        threadId,
        name: params.name,
        arguments: args,
        callbackUrl: url,
        secret,
        refreshBefore,
        initialNotifiedSeq: parseCursor(params.cursor),
      });
      // What already waits rings as soon as the subscription exists.
      deps.track(
        drain().catch((error) => reportFailure(threadId, null, error)),
        "ring new MCP Events subscription",
      );
      return {
        resultType: "complete",
        id,
        refreshBefore: refreshBefore.toISOString(),
        cursor: String(notifiedSeq),
        truncated: false,
      };
    },

    async unsubscribe(auth, params) {
      if (params.name !== INBOX_EVENT_NAME) return;
      const url = callbackUrl(params.delivery.url).toString();
      await deps.store.remove(
        subscriptionId(auth, url, params.name, chatArguments(params.arguments)),
      );
    },

    async ring(threadId) {
      await deps.store.markDue(threadId);
      await drain();
    },

    async sweep() {
      const purged = await deps.store.purgeExpired();
      await deps.store.markBehindDue();
      return purged + (await drain());
    },
  };
}

const CALLBACK_FETCH = {
  check(url: URL) {
    const refusal = addressRefusal(url);
    if (refusal) throw new Error(refusal);
  },
  maxRedirects: 0,
  redirectRefusal: (status: number) =>
    new Error(`The callback redirected (HTTP ${status}); Flow does not follow redirects`),
};

/** Standard Webhooks signature over `id.timestamp.body` with the base64 key after `whsec_`. */
export function sign(secret: string, webhookId: string, timestamp: string, body: string): string {
  const key = Buffer.from(secret.slice("whsec_".length), "base64");
  const digest = createHmac("sha256", key)
    .update(`${webhookId}.${timestamp}.${body}`)
    .digest("base64");
  return `v1,${digest}`;
}

function isWebhookSecret(secret: string): boolean {
  if (!/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) return false;
  const bytes = Buffer.from(secret.slice("whsec_".length), "base64").length;
  return bytes >= 24 && bytes <= 64;
}

/** Deterministic over the spec's key (principal, url, name, arguments); a routing handle only. */
function subscriptionId(
  auth: ConnectedAppAuth,
  url: string,
  name: string,
  args: { chat: string },
): string {
  const key = JSON.stringify([auth.connectedAppId, url, name, args.chat]);
  return `sub_${createHash("sha256").update(key).digest("hex").slice(0, 32)}`;
}

function isLoopback(url: URL): boolean {
  return (
    (url.protocol === "http:" || url.protocol === "https:") &&
    ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)
  );
}
