# www

`apps/www/src`: the public landing site. TanStack Start renders the routes at build time with the
app's address (1). Cloudflare Pages serves that HTML (2); the browser plays the landing page film,
an animated story driven by scrolling (3), and follows “Sign in” and “Start writing” links to the
app (4). The privacy policy, terms of service and support pages are linked from every footer.
www never calls the app or the server. Back to the [system](system.md).

```mermaid
flowchart LR
  browser["browser<br/><small>the visitor's tab</small>"]:::context
  routes["routes<br/><small>the landing page, the legal and support pages, and the document around it</small>"]:::module
  legal["legal<br/><small>privacy, terms and support text</small>"]:::feature
  landing["landing<br/><small>the film that plays as the visitor scrolls</small>"]:::feature
  chrome["chrome<br/><small>error and not-found views, base CSS, SEO tags</small>"]:::module
  app["app<br/><small>where the links lead</small>"]:::context
  design-tokens["design-tokens<br/><small>colours</small>"]:::context
  pages["Cloudflare Pages<br/><small>serves the built files</small>"]:::context
  routes -->|"1. prerenders the HTML with the app's address"| pages
  pages -->|"2. serves HTML and assets"| browser
  landing -->|"3. plays the film"| browser
  landing -->|"4. links Sign in and Start writing to"| app
  routes -->|"renders the front page from"| landing
  routes -->|"renders privacy, terms and support from"| legal
  routes -->|"wraps pages in"| chrome
  landing -->|"takes colours from"| design-tokens
```

## routes

The landing page at `/`, the `/privacy`, `/terms` and `/support` pages, and the [404 fallback](../../apps/www/src/routes/404.tsx).

- Kind: module
- Paths: `apps/www/src/routes`, `apps/www/src/router.tsx`
- Docs: [www AGENTS](../../apps/www/AGENTS.md)

## landing

The landing page: prerendered markup that a script then plays as a film.

The page must still read without script.

- Kind: feature
- Paths: `apps/www/src/features/landing`
- Docs: [www AGENTS](../../apps/www/AGENTS.md)
- Machines: [landing](../../apps/www/src/features/landing/.context/state-machines.md)

## legal

The privacy policy, terms of service and support pages.

The effective date is intentionally marked blank until the owner fills it.

- Kind: feature
- Paths: `apps/www/src/features/legal`

## chrome

What surrounds the page.

- Kind: module
- Paths: `apps/www/src/components`, `apps/www/src/styles`, `apps/www/src/utils`

## browser

The visitor's browser tab.

- Kind: context
- See: [browser](system.md#browser)

## app

`apps/app`: the web app.

www links to the app and never calls it.

- Kind: context
- See: [app](system.md#app)

## design-tokens

Where the colours live.

- Kind: context
- See: [design-tokens](code.md#design-tokens)

## pages

Cloudflare Pages serves `apps/www/dist/client` without a server process. For unknown paths it returns
the [prerendered 404 page](../../apps/www/src/routes/404.tsx) with status 404.

- Kind: context
- See: [www on Cloudflare Pages](system.md#www)
- Docs: [deploy runbook](../../docs/deploy/runbook.md#landing-site-pages)
