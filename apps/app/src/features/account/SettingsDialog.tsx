/**
 * SettingsDialog — the single settings surface for the authenticated app,
 * rendered as a routed overlay: setting `?settings=<section>` on any
 * authenticated route opens it. URL-addressable by construction — Back closes
 * it, refresh restores it, and a shared link lands on the exact section — while
 * the one component behaves identically over every authenticated route.
 *
 * The dialog shell (desktop rail and phone takeover) loads eagerly so Settings
 * opens at once; the section panels load lazily behind `DelayedContentSkeleton`.
 */

import { t } from "@lingui/core/macro";
import { Trans } from "@lingui/react/macro";
import { useSearch } from "@tanstack/react-router";
import type { LucideIcon } from "lucide-react";
import { CircleUserRound, CreditCard, Plug, SlidersHorizontal } from "lucide-react";
import { type ReactNode, Suspense } from "react";
import { DelayedContentSkeleton } from "@/components/app/DelayedContentSkeleton";
import { SurfaceLoadFailure } from "@/components/app/LoadFailure";
import { retryableLazy, SurfaceErrorBoundary } from "@/components/app/SurfaceErrorBoundary";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { SectionLabel as UiSectionLabel } from "@/components/ui/section-label";
import { usePhoneShell } from "@/hooks/use-phone-shell";
import { cn } from "@/lib/utils";
import { PhoneSettingsContent, type PhoneSettingsSectionItem } from "./PhoneSettings";
import type { SectionPresentation } from "./SettingsSections";
import { useSettingsNavigation } from "./settings-navigation";
import { SETTINGS_SECTIONS, type SettingsSection } from "./settings-sections";
import { useScrollActiveIntoView } from "./useScrollActiveIntoView";

export { useSettingsNavigation } from "./settings-navigation";

const settingsSectionsLazy = retryableLazy(() =>
  import("./SettingsSections").then((m) => ({ default: m.SettingsSections })),
);
const LazySettingsSections = settingsSectionsLazy.Component;

const SECTION_ICONS: Record<SettingsSection, LucideIcon> = {
  profile: CircleUserRound,
  preferences: SlidersHorizontal,
  connections: Plug,
  usage: CreditCard,
};

function SectionLabel({ section }: { section: SettingsSection }) {
  switch (section) {
    case "profile":
      return <Trans>Profile</Trans>;
    case "preferences":
      return <Trans>Preferences</Trans>;
    case "connections":
      return <Trans>Connections</Trans>;
    case "usage":
      return <Trans>Credits</Trans>;
  }
}

function phoneSections(): PhoneSettingsSectionItem[] {
  return SETTINGS_SECTIONS.map((section) => ({
    section,
    icon: SECTION_ICONS[section],
    label: <SectionLabel section={section} />,
  }));
}

function SettingsBody({
  section,
  presentation,
}: {
  section: SettingsSection | undefined;
  presentation: SectionPresentation;
}) {
  return (
    <SurfaceErrorBoundary
      onReset={settingsSectionsLazy.reset}
      fallback={(retry) => (
        <SurfaceLoadFailure
          title={<Trans>Couldn’t open Settings</Trans>}
          onRetry={retry}
          className="px-0"
        />
      )}
    >
      <Suspense fallback={<DelayedContentSkeleton className="p-0" />}>
        <LazySettingsSections section={section} presentation={presentation} />
      </Suspense>
    </SurfaceErrorBoundary>
  );
}

export function SettingsDialog() {
  const search = useSearch({ strict: false }) as { settings?: SettingsSection };
  const { switchSection, close } = useSettingsNavigation();
  const isPhone = usePhoneShell();

  const section = search.settings;

  return (
    <Dialog
      open={section !== undefined}
      onOpenChange={(next) => {
        if (!next) close();
      }}
    >
      {isPhone === null ? null : isPhone ? (
        <PhoneSettingsContent
          section={section}
          sections={phoneSections()}
          onSwitchSection={switchSection}
        >
          <SettingsBody section={section} presentation="phone" />
        </PhoneSettingsContent>
      ) : (
        <DialogContent className="@container/settings flex h-[540px] max-w-[min(48rem,calc(100%-2rem))] gap-0 overflow-hidden rounded-lg p-0">
          {/* A container can't query itself, so the direction switch lives one level in. */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col @[40rem]/settings:flex-row">
            <aside className="flex shrink-0 flex-col gap-3 border-b border-border-subtle bg-ink-fill px-3 pt-4 pb-2 @[40rem]/settings:w-52 @[40rem]/settings:gap-4 @[40rem]/settings:border-r @[40rem]/settings:border-b-0 @[40rem]/settings:py-4">
              <DialogTitle className="px-2">
                <Trans>Settings</Trans>
              </DialogTitle>
              <DialogDescription className="sr-only">
                <Trans>Account settings.</Trans>
              </DialogDescription>
              <nav className="flex flex-col gap-4" aria-label={t`Settings sections`}>
                <SectionGroup label={<Trans>Account</Trans>}>
                  {SETTINGS_SECTIONS.map((item) => (
                    <SectionLink
                      key={item}
                      section={item}
                      active={section}
                      onSelect={switchSection}
                    />
                  ))}
                </SectionGroup>
              </nav>
            </aside>
            <DialogBody className="mx-0 min-w-0 flex-1 py-5 pr-12 pl-4 @[40rem]/settings:pl-6">
              <SettingsBody section={section} presentation="desktop" />
            </DialogBody>
          </div>
        </DialogContent>
      )}
    </Dialog>
  );
}

function SectionGroup({ label, children }: { label: ReactNode; children: ReactNode }) {
  return (
    <div className="flex flex-col gap-1">
      <UiSectionLabel className="hidden px-2 @[40rem]/settings:block">{label}</UiSectionLabel>
      <div className="-mx-1 flex gap-1 overflow-x-auto px-1 py-1 @[40rem]/settings:mx-0 @[40rem]/settings:flex-col @[40rem]/settings:overflow-visible @[40rem]/settings:p-0">
        {children}
      </div>
    </div>
  );
}

function SectionLink({
  section,
  active,
  onSelect,
}: {
  section: SettingsSection;
  active: SettingsSection | undefined;
  onSelect: (section: SettingsSection) => void;
}) {
  const Icon = SECTION_ICONS[section];
  const isActive = section === active;
  const ref = useScrollActiveIntoView(isActive);
  return (
    <button
      ref={ref}
      type="button"
      onClick={() => onSelect(section)}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "focus-ring flex shrink-0 scroll-mx-2 items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-left text-sm transition-colors",
        isActive
          ? "bg-ink-fill-strong font-medium text-foreground"
          : "text-muted-foreground hover:bg-ink-fill hover:text-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <SectionLabel section={section} />
    </button>
  );
}
