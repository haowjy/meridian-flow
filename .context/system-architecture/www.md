# www

`apps/www/src`: the public landing site. A visitor's browser asks for the page (1), a route renders the landing page with the app's address (2), the page plays its film, an animated story driven by scrolling (3), and its "Sign in" and "Start writing" links lead to the app (4). The privacy policy, terms of service and support pages are plain routes, linked from the footer on every page. www never calls the app or the server. Back to the [system](system.md).

```mermaid
flowchart LR
  browser["browser<br/><small>the visitor's tab</small>"]:::context
  routes["routes<br/><small>the landing page, the legal and support pages, and the document around it</small>"]:::module
  legal["legal<br/><small>privacy, terms and support text</small>"]:::feature
  landing["landing<br/><small>the film that plays as the visitor scrolls</small>"]:::feature
  chrome["chrome<br/><small>error and not-found views, base CSS, SEO tags</small>"]:::module
  app["app<br/><small>where the links lead</small>"]:::context
  design-tokens["design-tokens<br/><small>colours</small>"]:::context
  browser -->|"1. asks for the page"| routes
  routes -->|"2. renders it with the app's address"| landing
  landing -->|"3. plays the film"| browser
  landing -->|"4. links Sign in and Start writing to"| app
  routes -->|"renders privacy, terms and support from"| legal
  routes -->|"wraps pages in"| chrome
  landing -->|"takes colours from"| design-tokens
```

## routes

The landing page at `/`, the `/privacy`, `/terms` and `/support` pages, and the root document around them.

`routes/index.tsx` reads the app's origin on the server (`MERIDIAN_APP_ORIGIN`, else the production or dev address) and passes it to the landing page, adding the canonical link and structured data. `routes/__root.tsx` sets the head, the font preload and the theme colour, and puts the site footer after every page.

- Kind: module
- Paths: `apps/www/src/routes`, `apps/www/src/router.tsx`
- Docs: [www AGENTS](../../apps/www/AGENTS.md)

## landing

The landing page: server-rendered markup that a script then plays as a film.

React renders the markup, so the page reads without script. `film.ts` then animates it frame by frame from the beats in `timeline.ts`; CSS decides where things sit.

- Kind: feature
- Paths: `apps/www/src/features/landing`
- Docs: [www AGENTS](../../apps/www/AGENTS.md)
- Machines: [landing](../../apps/www/src/features/landing/.context/state-machines.md)

## legal

The privacy policy, terms of service and support pages.

Plain text pages in one layout. `operator.tsx` holds the operator's name, support email, governing law and effective date; each shows as a marked blank until the owner fills it.

- Kind: feature
- Paths: `apps/www/src/features/legal`

## chrome

What surrounds the page.

The error boundary, the not-found view, the site footer, the base stylesheet and the SEO meta helper.

- Kind: module
- Paths: `apps/www/src/components`, `apps/www/src/styles`, `apps/www/src/utils`

## browser

The visitor's browser tab.

Plays the film and follows the links. This site has no sign-in.

- Kind: context
- See: [browser](system.md#browser)

## app

`apps/app`: the web app.

www links to it and never calls it.

- Kind: context
- See: [app](system.md#app)

## design-tokens

Where the colours live.

www imports no other workspace package.

- Kind: context
- See: [design-tokens](code.md#design-tokens)
