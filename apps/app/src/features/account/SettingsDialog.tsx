/**
 * SettingsDialog — the single settings surface for the authenticated app,
 * rendered as a routed overlay: setting `?settings=<section>` on any
 * authenticated route opens it. URL-addressable by construction — Back closes
 * it, refresh restores it, and a shared link lands on the exact section — while
 * the one component behaves identically over every authenticated route.
 *
 * Two presentations, one mounted Dialog and one routed mechanism:
 * - Desktop: centered modal with a left section rail.
 * - Phone (`usePhoneShell()`): full-screen takeover (fade only, no zoom) via
 *   `PhoneSettingsContent` — WebKit blanks transform-animated content under
 *   overflow clipping + radius.
 */

import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import type { LucideIcon } from "lucide-react";
import {
  CircleUserRound,
  CreditCard,
  KeyRound,
  Laptop,
  Plug,
  SlidersHorizontal,
} from "lucide-react";
import { type ReactNode, useCallback, useEffect } from "react";
import { useSharedAccountSettings } from "@/client/account/AccountSettingsProvider";
import type { AccountPreference, SettingKey } from "@/client/account/useAccountSettings";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import {
  Dialog,
  DialogBody,
  DialogContent,
  DialogDescription,
  DialogTitle,
} from "@/components/ui/dialog";
import { Input } from "@/components/ui/input";
import { role } from "@/components/ui/roles";
import { SectionLabel as UiSectionLabel } from "@/components/ui/section-label";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { ByoUsageList } from "@/features/billing/ByoUsageList";
import { UsageCard } from "@/features/billing/UsageCard";
import { ConnectedAppsSection } from "@/features/connected-apps/ConnectedAppsSection";
import { ConnectionsSection } from "@/features/connections/ConnectionsSection";
import { LocalDetectorSettingsRow } from "@/features/editor/prose-check/LocalDetectorSettingsRow";
import { AiAccountsSection } from "@/features/providers/AiAccountsSection";
import { usePhoneShell } from "@/hooks/use-phone-shell";
import { useTextSize } from "@/hooks/use-text-size";
import { SUPPORTED_LOCALES, type SupportedLocale } from "@/lib/i18n";
import { changeTextSize, TEXT_SIZES, type TextSize } from "@/lib/text-size";
import { UI_THEMES, type UiTheme } from "@/lib/ui-theme";
import { cn } from "@/lib/utils";
import { PhoneSettingsContent, type PhoneSettingsSectionItem } from "./PhoneSettings";
import { SETTINGS_SECTIONS, type SettingsSection } from "./settings-sections";

export function useSettingsNavigation() {
  const navigate = useNavigate();
  const defaultSection: SettingsSection = "preferences";

  const setSection = useCallback(
    (section: SettingsSection | undefined, replace: boolean) => {
      void navigate({
        to: ".",
        search: (prev: Record<string, unknown>) => ({ ...prev, settings: section }),
        state: (prev) => prev,
        replace,
      });
    },
    [navigate],
  );

  const open = useCallback(
    (section?: SettingsSection) => setSection(section ?? defaultSection, false),
    [setSection],
  );
  const switchSection = useCallback(
    (section: SettingsSection) => setSection(section, true),
    [setSection],
  );
  const close = useCallback(() => setSection(undefined, false), [setSection]);

  return { defaultSection, open, switchSection, close };
}

const SECTION_ICONS: Record<SettingsSection, LucideIcon> = {
  profile: CircleUserRound,
  preferences: SlidersHorizontal,
  "ai-accounts": KeyRound,
  connections: Plug,
  "connected-apps": Laptop,
  usage: CreditCard,
};

function SectionLabel({ section }: { section: SettingsSection }) {
  switch (section) {
    case "profile":
      return <Trans>Profile</Trans>;
    case "preferences":
      return <Trans>Preferences</Trans>;
    case "ai-accounts":
      return <Trans>AI accounts</Trans>;
    case "connections":
      return <Trans>Chat tools</Trans>;
    case "connected-apps":
      return <Trans>Connected apps</Trans>;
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

const SECTION_CONTENT: Record<SettingsSection, (presentation: SectionPresentation) => ReactNode> = {
  profile: (presentation) => <ProfileSection presentation={presentation} />,
  preferences: (presentation) => <PreferencesSection presentation={presentation} />,
  "ai-accounts": () => <AiAccountsSection />,
  connections: () => <ConnectionsSection />,
  "connected-apps": () => <ConnectedAppsSection />,
  usage: () => <UsageSection />,
};

function SectionContent({
  section,
  presentation,
}: {
  section: SettingsSection | undefined;
  presentation: SectionPresentation;
}) {
  return section ? SECTION_CONTENT[section](presentation) : null;
}

export function SettingsDialog() {
  const search = useSearch({ strict: false }) as { settings?: SettingsSection };
  const { open, switchSection, close } = useSettingsNavigation();
  const isPhone = usePhoneShell();

  const section = search.settings;

  useEffect(() => {
    function onKeyDown(event: KeyboardEvent) {
      if ((event.metaKey || event.ctrlKey) && event.key === ",") {
        event.preventDefault();
        open();
      }
    }
    window.addEventListener("keydown", onKeyDown);
    return () => window.removeEventListener("keydown", onKeyDown);
  }, [open]);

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
          <SectionContent section={section} presentation="phone" />
        </PhoneSettingsContent>
      ) : (
        <DialogContent
          size="viewer"
          padding="none"
          className="@container/settings flex h-[min(54rem,calc(100svh-3rem))] gap-0 overflow-hidden"
        >
          {/* A container can't query itself, so the direction switch lives one level in. */}
          <div className="flex min-h-0 min-w-0 flex-1 flex-col @[40rem]/settings:flex-row">
            <aside className="flex shrink-0 flex-col gap-3 border-b border-border-subtle bg-ink-fill px-3 pt-4 pb-2 @[40rem]/settings:w-52 @[40rem]/settings:gap-4 @[40rem]/settings:border-r @[40rem]/settings:border-b-0 @[40rem]/settings:py-5 @[52rem]/settings:w-56">
              <DialogTitle className="px-2 pr-10 @[40rem]/settings:pr-2">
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
            <DialogBody className="mx-0 min-w-0 flex-1 px-5 py-5 @[40rem]/settings:px-11 @[40rem]/settings:py-7">
              <SectionContent section={section} presentation="desktop" />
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
      <div className="flex flex-wrap gap-1 py-1 @[40rem]/settings:flex-col @[40rem]/settings:flex-nowrap @[40rem]/settings:p-0">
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
  return (
    <button
      type="button"
      onClick={() => onSelect(section)}
      aria-current={isActive ? "page" : undefined}
      className={cn(
        "focus-ring flex shrink-0 items-center gap-2 whitespace-nowrap rounded-md px-2 py-1.5 text-left text-sm font-medium transition-colors",
        isActive
          ? "bg-ink-fill-strong text-foreground"
          : "text-muted-foreground hover:bg-ink-fill hover:text-foreground",
      )}
    >
      <Icon className="size-4 shrink-0" aria-hidden />
      <SectionLabel section={section} />
    </button>
  );
}

function TextSizeLabel({ textSize }: { textSize: TextSize }) {
  switch (textSize) {
    case "sm":
      return <Trans>Small</Trans>;
    case "md":
      return <Trans>Medium</Trans>;
    case "lg":
      return <Trans>Large</Trans>;
  }
}

function UiThemeLabel({ theme }: { theme: UiTheme }) {
  switch (theme) {
    case "ink-jade":
      return <Trans>Light</Trans>;
    case "dark":
      return <Trans>Dark</Trans>;
  }
}

function SectionHeading({ title, description }: { title: ReactNode; description: ReactNode }) {
  return (
    <header className="mb-5">
      <h2 className={role.sectionHeading}>{title}</h2>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
    </header>
  );
}

type SectionPresentation = "desktop" | "phone";

function rowLayout(presentation: SectionPresentation) {
  const desktop = presentation === "desktop";
  return {
    row: cn(
      "flex flex-col gap-1.5",
      desktop &&
        "@[40rem]/settings:flex-row @[40rem]/settings:items-center @[40rem]/settings:gap-6",
    ),
    label: cn(
      "text-sm font-medium text-foreground",
      desktop && "@[40rem]/settings:w-28 @[40rem]/settings:shrink-0",
    ),
    control: cn("w-full", desktop && "@[40rem]/settings:w-auto @[40rem]/settings:flex-1"),
  };
}

function ProfileSection({ presentation = "desktop" }: { presentation?: SectionPresentation }) {
  const { user } = useAuth();
  const layout = rowLayout(presentation);
  const fields: Array<[label: string, value: string]> = [
    [t`First name`, user?.firstName ?? ""],
    [t`Last name`, user?.lastName ?? ""],
    [t`Email`, user?.email ?? ""],
  ];

  return (
    <div>
      <SectionHeading
        title={<Trans>Profile</Trans>}
        description={<Trans>Your account profile.</Trans>}
      />
      <div className="flex flex-col gap-4">
        {fields.map(([label, value]) => (
          <div key={label} className={layout.row}>
            <span className={layout.label}>{label}</span>
            <Input aria-label={label} value={value} readOnly className={layout.control} />
          </div>
        ))}
      </div>
    </div>
  );
}

function PreferencesSection({ presentation = "desktop" }: { presentation?: SectionPresentation }) {
  // Translated control labels react to the active locale, independently of account values.
  useLingui();
  const settings = useSharedAccountSettings();
  const language = settings.preference("language");
  const theme = settings.preference("theme");
  const currentLocale = language.value;
  const currentTextSize = useTextSize();
  const currentUiTheme = theme.value;
  const layout = rowLayout(presentation);
  const rowClassName = layout.row;
  const labelClassName = layout.label;
  const triggerClassName = cn("focus-ring", layout.control);

  return (
    <div>
      <SectionHeading
        title={<Trans>Preferences</Trans>}
        description={<Trans>Appearance and behavior settings.</Trans>}
      />

      <section
        className="space-y-4 rounded-lg border border-border-subtle p-4"
        aria-label={t`Synced`}
      >
        <PreferenceGroupHeading title={<Trans>Synced</Trans>} />
        <div className={rowClassName}>
          <span className={labelClassName}>
            <Trans>Theme</Trans>
          </span>
          <Select value={currentUiTheme} onValueChange={(value) => theme.change(value as UiTheme)}>
            <SelectTrigger
              className={triggerClassName}
              aria-label={t`Color theme`}
              aria-busy={theme.pending || undefined}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {UI_THEMES.map((theme) => (
                <SelectItem key={theme} value={theme}>
                  <UiThemeLabel theme={theme} />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <PreferenceError preference={theme} />
        <div className={rowClassName}>
          <span className={labelClassName}>
            <Trans>Language</Trans>
          </span>
          <Select
            value={currentLocale}
            onValueChange={(value) => language.change(value as SupportedLocale)}
          >
            <SelectTrigger
              className={triggerClassName}
              aria-label={t`Interface language`}
              aria-busy={language.pending || undefined}
            >
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {SUPPORTED_LOCALES.map(({ code, label }) => (
                <SelectItem key={code} value={code}>
                  {label}
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>

        <PreferenceError preference={language} />
        <StatsForNerdsRow />
        <ProductTelemetryRow />
      </section>
      <section
        className="mt-4 space-y-4 rounded-lg border border-border-subtle p-4"
        aria-label={t`This browser only`}
      >
        <PreferenceGroupHeading title={<Trans>This browser only</Trans>} />
        <div className={rowClassName}>
          <span className={labelClassName}>
            <Trans>Text size</Trans>
          </span>
          <Select
            value={currentTextSize}
            onValueChange={(value) => changeTextSize(value as TextSize)}
          >
            <SelectTrigger className={triggerClassName} aria-label={t`Reading text size`}>
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              {TEXT_SIZES.map((textSize) => (
                <SelectItem key={textSize} value={textSize}>
                  <TextSizeLabel textSize={textSize} />
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        </div>
        <LocalDetectorSettingsRow />
      </section>
    </div>
  );
}

function StatsForNerdsRow() {
  const preference = useSharedAccountSettings().preference("statsForNerds");
  const enabled = preference.value;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">
            <Trans>Reply details</Trans>
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <Trans>Show token counts and the model on each reply</Trans>
          </p>
        </div>
        <Switch
          checked={enabled}
          onCheckedChange={preference.change}
          aria-busy={preference.pending || undefined}
          aria-label={t`Reply details`}
        />
      </div>
      <PreferenceError preference={preference} />
    </div>
  );
}

function ProductTelemetryRow() {
  const preference = useSharedAccountSettings().preference("telemetryEnabled");
  const enabled = preference.value;
  return (
    <div className="space-y-1.5">
      <div className="flex items-center justify-between gap-6">
        <div className="min-w-0">
          <div className="text-sm font-medium text-foreground">
            <Trans>Product telemetry</Trans>
          </div>
          <p className="mt-0.5 text-sm text-muted-foreground">
            <Trans>
              Share basic usage and performance data to help improve Meridian Flow. Never includes
              your writing.
            </Trans>
          </p>
        </div>
        <Switch
          checked={enabled}
          onCheckedChange={preference.change}
          aria-busy={preference.pending || undefined}
          aria-label={t`Product telemetry`}
        />
      </div>
      <PreferenceError preference={preference} />
    </div>
  );
}

function UsageSection() {
  return (
    <div>
      <SectionHeading
        title={<Trans>Credits</Trans>}
        description={<Trans>How much of your plan you have used this month.</Trans>}
      />

      <div className="space-y-5">
        <UsageCard variant="compact" />
        <ByoUsageList variant="compact" />

        <Button asChild variant="outline">
          <Link to="/billing">
            <Trans>Manage billing</Trans>
          </Link>
        </Button>
      </div>
    </div>
  );
}

function PreferenceGroupHeading({ title }: { title: ReactNode }) {
  return <h3 className="text-sm font-semibold text-foreground">{title}</h3>;
}
function PreferenceError<K extends SettingKey>({
  preference,
}: {
  preference: AccountPreference<K>;
}) {
  return preference.error ? (
    <InlineErrorRow
      message={
        preference.error.kind === "rejected"
          ? t`Couldn’t save this preference.`
          : t`Couldn’t confirm this preference saved.`
      }
      onRetry={preference.retry}
    />
  ) : null;
}
