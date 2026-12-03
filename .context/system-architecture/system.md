# The running system

What runs when a writer uses Meridian Flow. Follow the numbers for one chat message: the browser
sends it (1), the server asks a model for a reply (2), saves the reply and the model's edits in
Postgres (3), and streams both back (4). The other boxes show what that path depends on. Under `pnpm dev`, the app, API and database use separate local ports. The [staging workflow](../../.github/workflows/deploy-staging.yml) targets Railway and Cloudflare Pages.
Step by step: [a message becomes an edit](flows/message-becomes-edit.md).

```mermaid
flowchart LR
  subgraph processes["App processes"]
    app["app<br/><small>serves the pages, signs the writer in</small>"]:::service
    server["server<br/><small>runs the chat, edits documents, keeps state</small>"]:::service
  end
  browser["browser<br/><small>the writer's tab: editor and chat</small>"]:::client
  models["models<br/><small>the AI providers</small>"]:::external
  postgres["postgres<br/><small>the one database</small>"]:::store
  workos["workos<br/><small>hosted sign-in</small>"]:::external
  objectstore["objectstore<br/><small>uploaded and imported file bytes</small>"]:::store
  stripe["stripe<br/><small>payments for credits</small>"]:::external
  www["Cloudflare Pages<br/><small>serves the landing files (www)</small>"]:::external
  mf["mf<br/><small>command-line client for debugging</small>"]:::client
  ci["ci<br/><small>builds, tests, migrates</small>"]:::external
  browser -->|"1. sends the message"| server
  server -->|"2. asks for a reply"| models
  server -->|"3. saves the reply and its edits"| postgres
  server -->|"4. streams the reply and the edits"| browser
  mf -->|"uses the API and thread socket"| server
  browser -->|"loads the pages"| app
  app -->|"signs the writer in"| workos
  app -->|"fetches data while rendering a page"| server
  server -->|"stores and fetches bytes"| objectstore
  models -->|"fetch signed links to a file the model reads"| objectstore
  server <-->|"checkout, payment webhook"| stripe
  browser -->|"loads the landing page"| www
  www -->|"links to sign-in and sign-up"| app
  %% at browser 0 205
  %% at app 340 120
  %% at server 340 365
  %% at models 680 545
  %% at postgres 690 360
  %% at objectstore 1000 415
  %% at workos 690 95
  %% at stripe 1000 205
  %% at www 0 0
  %% at mf 0 435
  %% at ci 995 0
```

## browser

The writer's browser: the app's JavaScript, local replicas in IndexedDB, a send journal in localStorage, two sockets.

IndexedDB holds local copies of documents and folders, and localStorage holds each sent message until the server confirms it. One WebSocket carries chat, another document sync.

- Kind: client
- Paths: `apps/app/src/router.tsx`, `apps/app/src/routes/__root.tsx`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)
- Opens: [App](app.md)

## app

`@meridian/app`: TanStack Start on Nitro. Serves pages and owns the sign-in callback.

Renders pages on the server and owns sign-in (`/login`, `/logout`, `/end-session`, `/signup`, `/api/auth/callback`). Every other `/api/*` request and both sockets go to the server; under `pnpm dev` the Vite proxy forwards them.

- Kind: service
- Paths: `apps/app/src/start.ts`, `apps/app/src/server/meridian-authkit-middleware.ts`, `apps/app/vite.config.ts`
- Docs: [app CONTEXT](../../apps/app/.context/CONTEXT.md)
- Opens: [App](app.md)

## server

`@meridian/server`: Nitro. REST, the thread-event socket, the Loro socket and the domains behind them.

The server owns chat, documents and files. One process serves `/api/*`, the thread socket at `/api/threads/ws`, and the Loro room socket at `/ws/loro` (documents' rooms and the tree lists'). The app graph owns the thread hub and Loro gateway. The hub, rooms and model-call credit holds live in process memory, so there must be one steady-state replica. During a rolling deploy, each process sees only its own holds.

- Kind: service
- Paths: `apps/server/nitro.config.ts`, `apps/server/server/lib/app.ts`, `apps/server/server/lib/compose.ts`, `apps/server/server/plugins/startup.ts`
- Docs: [server CONTEXT](../../apps/server/.context/CONTEXT.md)
- Machines: [lib](../../apps/server/server/lib/.context/state-machines.md)
- Opens: [Server](server.md)

## www

`@meridian/www`: the public landing site. Cloudflare Pages serves prerendered HTML and static assets.

"Sign in" and "Start writing" are plain links to the app; www never calls it.

- Kind: external
- Paths: `apps/www/src/router.tsx`, `apps/www/src/routes/index.tsx`
- Docs: [www AGENTS](../../apps/www/AGENTS.md)
- Machines: [landing](../../apps/www/src/features/landing/.context/state-machines.md)
- Opens: [www](www.md)

## postgres

Postgres 19 with the `pg_bigm` extension: the only database.

The server listens on `thread_events` to wake the thread hub. The baseline creates the `pg_bigm`
extension, so a hosted Postgres without it won't do.

- Kind: store
- Paths: `packages/database/src/schema`, `packages/database/src/migrations`, `tools/postgres/Dockerfile`
- Docs: [database CONTEXT](../../packages/database/.context/CONTEXT.md)
- See: [database package](code.md#database)

## objectstore

Where uploaded and imported file bytes live, behind `ObjectStorePort`.

Two adapters, `local` (disk) and `s3`, built by `createObjectStoreFromEnv` in
`lib/object-store-factory.ts` from `OBJECT_STORE_PROVIDER`. The staging runbook uses local disk on a persistent volume. The model gets expiring signed links for images and PDFs; the provider fetches the bytes.

- Kind: store
- Paths: `apps/server/server/domains/storage/ports/object-store.ts`, `apps/server/server/lib/object-store-factory.ts`
- Docs: [storage CONTEXT](../../apps/server/server/domains/storage/.context/CONTEXT.md)

## models

The model providers: Anthropic, OpenAI, DeepSeek, Gemini and DeepInfra. A model has one id (its maker's); `model-catalog.json` says which host serves it (DeepInfra serves `deepseek-flash` and `hy4-flash`) and what writers pay.

Called through one gateway, with no fallback between providers. With no provider key, or `MODEL_PROVIDER=mock`, a mock provider runs in process.

- Kind: external
- Paths: `apps/server/server/lib/gateway/registry.ts`, `apps/server/server/lib/gateway/registry-build.ts`, `apps/server/server/lib/gateway/model-catalog.json`, `apps/server/server/lib/gateway/model-data.json`, `apps/server/server/lib/gateway/models-snapshot.json`, `apps/server/scripts/models-refresh.ts`
- Docs: [gateway wiring CONTEXT](../../apps/server/server/lib/gateway/.context/CONTEXT.md), [gateway package CONTEXT](https://github.com/haowjy/meridian-runtime/blob/main/src/gateway/.context/CONTEXT.md), [runtime CONTEXT](../../apps/server/server/domains/runtime/.context/CONTEXT.md)

## workos

WorkOS AuthKit: hosted sign-in and the sealed `wos-session` cookie.

The app sets the cookie at the callback and the server unseals it on every request. The callback is registered on the app's origin, so a deployed system needs one origin for app and API.

- Kind: external
- Paths: `apps/server/server/lib/auth.ts`, `apps/app/src/routes/api/auth/callback.tsx`
- Docs: [server CONTEXT](../../apps/server/.context/CONTEXT.md)

## stripe

Stripe: checkout sessions and a webhook.

Credit grants come from the webhook and balances from the ledger in Postgres, never from Stripe at read time.

- Kind: external
- Paths: `apps/server/server/domains/billing/adapters/stripe/stripe-gateway.ts`, `apps/server/server/routes/api/billing/webhooks/stripe.post.ts`
- Docs: [billing CONTEXT](../../apps/server/server/domains/billing/.context/CONTEXT.md)

## mf

`./mf`: the command-line client for debugging and for agents.

Uses the same HTTP routes, thread socket client and view model as the app. It talks to the current worktree's `pnpm dev` server, found through the stack's record, or to the one `MF_SERVER_URL` names.

- Kind: client
- Paths: `tools/mf/src/main.ts`, `tools/mf/src/core/session.ts`
- Docs: [thread-client CONTEXT](../../packages/thread-client/.context/CONTEXT.md)

## ci

GitHub Actions: manual CI and a staging deploy on pushes to `main` once enabled.

`deploy-staging.yml` deploys `server`, `app` and `ingress` to Railway and uploads the landing site
to Cloudflare Pages from the same commit. The Caddy ingress (`tools/deploy/ingress/`) gives the app and
API one origin, separate from the Pages origin. `tools/deploy/smoke-check.sh` checks both origins.
Production has no pipeline yet.

- Kind: external
- Paths: `.github/workflows/deploy-staging.yml`, `tools/deploy/smoke-check.sh`, `tools/deploy/ingress/Caddyfile`
- Docs: [deploy runbook](../../docs/deploy/runbook.md)
