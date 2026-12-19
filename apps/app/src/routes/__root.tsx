import { I18nProvider } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import {
  createRootRouteWithContext,
  HeadContent,
  Outlet,
  Scripts,
  useMatches,
} from "@tanstack/react-router";
import { getGlobalStartContext } from "@tanstack/react-start";
import { AuthKitProvider, getAuthAction } from "@workos/authkit-tanstack-react-start/client";
import type { ReactNode } from "react";
import { useEffect, useRef, useSyncExternalStore } from "react";
import { useSignedOutCopyCleanup } from "@/client/account/session-watch";
import { installReleaseWatch } from "@/client/release/release";
import { AnnouncementRegion } from "@/components/app/AnnouncementRegion";
import { LINK_CHIP_ICON_CSS } from "@/components/app/link-chip/family-icons";
import { TooltipProvider } from "@/components/ui/tooltip";
import type { SpaceKeyRecord } from "@/features/project/routing/space-keys";
import { trackInputModality } from "@/lib/focus-follow";
import {
  activateLocale,
  DEFAULT_LOCALE,
  i18n,
  type LocaleSignals,
  readLocaleSignals,
  resolveLocale,
  type SupportedLocale,
} from "@/lib/i18n";
import { IOS_FOCUS_ZOOM_BOOT_SCRIPT } from "@/lib/ios-focus-zoom";
import { TEXT_SIZE_BOOT_SCRIPT } from "@/lib/text-size";
import { createUiThemeBootScript } from "@/lib/ui-theme";
import { PERSISTENT_SHELL_OPTIONS } from "@/router-shell";
import globalCssUrl from "@/styles/globals.css?url";

export const Route = createRootRouteWithContext<{ spaceKeys: SpaceKeyRecord }>()({
  ...PERSISTENT_SHELL_OPTIONS,
  head: () => ({
    meta: [
      { charSet: "utf-8" },
      {
        name: "viewport",
        content:
          "width=device-width, initial-scale=1, viewport-fit=cover, interactive-widget=resizes-content",
      },
      { title: "Meridian" },
    ],
    links: [
      { rel: "preconnect", href: "https://fonts.googleapis.com" },
      { rel: "preconnect", href: "https://fonts.gstatic.com", crossOrigin: "" },
      {
        rel: "stylesheet",
        href: "https://fonts.googleapis.com/css2?family=Inter:ital,wght@0,400;0,500;0,600;0,700;1,400;1,500;1,600;1,700&family=Newsreader:opsz,wght@6..72,500&display=swap",
      },
      { rel: "icon", type: "image/svg+xml", href: "/favicon.svg" },
      { rel: "stylesheet", href: globalCssUrl },
    ],
  }),
  loader: async () => {
    const request = (getGlobalStartContext() as { request?: Request } | undefined)?.request;
    const localeSignals = readLocaleSignals(request);
    const auth = await getAuthAction();
    return { auth, localeSignals };
  },
  shellComponent: RootDocument,
  component: RootComponent,
  notFoundComponent: () => (
    <main className="grid min-h-svh place-items-center bg-background text-foreground">
      <Trans>Not Found</Trans>
    </main>
  ),
});

function RootComponent() {
  const { auth } = Route.useLoaderData();
  useSignedOutCopyCleanup(!auth.user);
  return (
    <AuthKitProvider initialAuth={auth} onSessionExpired={false}>
      <Outlet />
    </AuthKitProvider>
  );
}

function RootDocument({ children }: Readonly<{ children: ReactNode }>) {
  const matches = useMatches();
  const rootData = matches.find((match) => match.routeId === "__root__")?.loaderData as
    | { localeSignals?: LocaleSignals }
    | undefined;
  const account = matches.find((match) => match.routeId === "/_authenticated")?.loaderData as
    | {
        user?: {
          userId: string;
          accountSettings?: {
            theme: import("@/lib/ui-theme").UiTheme;
            language?: SupportedLocale;
          } | null;
        };
      }
    | undefined;
  const user = account?.user;
  const themeBootScript = createUiThemeBootScript(
    user ? { accountId: user.userId, theme: user.accountSettings?.theme } : undefined,
  );
  const initialLocale = resolveLocale(rootData?.localeSignals, user?.accountSettings?.language);
  // Activate before children render so SSR and hydration read the same catalog;
  // seed only once on the client so later Settings language changes stay in effect.
  const initializedLocaleRef = useRef(false);
  if (typeof window === "undefined" || !initializedLocaleRef.current) {
    activateLocale(initialLocale);
    initializedLocaleRef.current = true;
  }
  const locale = useSyncExternalStore(
    (onChange) => i18n.on("change", onChange),
    () => i18n.locale || DEFAULT_LOCALE,
    () => initialLocale,
  );

  useEffect(() => {
    trackInputModality(document);
    installReleaseWatch();
  }, []);

  return (
    <html lang={locale} suppressHydrationWarning>
      <head>
        <script dangerouslySetInnerHTML={{ __html: TEXT_SIZE_BOOT_SCRIPT }} />
        <script dangerouslySetInnerHTML={{ __html: themeBootScript }} />
        <HeadContent />
        <style dangerouslySetInnerHTML={{ __html: LINK_CHIP_ICON_CSS }} />
        <script dangerouslySetInnerHTML={{ __html: IOS_FOCUS_ZOOM_BOOT_SCRIPT }} />
      </head>
      <body>
        <I18nProvider i18n={i18n}>
          <TooltipProvider>
            <AnnouncementRegion />
            {children}
          </TooltipProvider>
        </I18nProvider>
        <Scripts />
      </body>
    </html>
  );
}
