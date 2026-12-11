import { t } from "@lingui/core/macro";
import { useLingui } from "@lingui/react";
import { Trans } from "@lingui/react/macro";
import { Link } from "@tanstack/react-router";
import { useAuth } from "@workos/authkit-tanstack-react-start/client";
import type { ReactNode } from "react";
import { useSharedAccountSettings } from "@/client/account/AccountSettingsProvider";
import type { AccountPreference, SettingKey } from "@/client/account/useAccountSettings";
import { InlineErrorRow } from "@/components/app/InlineErrorRow";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { role } from "@/components/ui/roles";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Switch } from "@/components/ui/switch";
import { UsageCard } from "@/features/billing/UsageCard";
import { ConnectionsSection } from "@/features/connections/ConnectionsSection";
import { useTextSize } from "@/hooks/use-text-size";
import { SUPPORTED_LOCALES, type SupportedLocale } from "@/lib/i18n";
import { changeTextSize, TEXT_SIZES, type TextSize } from "@/lib/text-size";
import { UI_THEMES, type UiTheme } from "@/lib/ui-theme";
import { cn } from "@/lib/utils";
import type { SettingsSection } from "./settings-sections";

export type SectionPresentation = "desktop" | "phone";

const SECTION_CONTENT: Record<SettingsSection, (presentation: SectionPresentation) => ReactNode> = {
  profile: (presentation) => <ProfileSection presentation={presentation} />,
  preferences: (presentation) => <PreferencesSection presentation={presentation} />,
  connections: () => <ConnectionsSection />,
  usage: () => <UsageSection />,
};

export function SettingsSections({
  section,
  presentation,
}: {
  section: SettingsSection | undefined;
  presentation: SectionPresentation;
}) {
  return section ? SECTION_CONTENT[section](presentation) : null;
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

      <section className="space-y-4" aria-label={t`All your devices`}>
        <PreferenceGroupHeading
          title={<Trans>All your devices</Trans>}
          description={<Trans>Saved to your account</Trans>}
        />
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
      </section>
      <section
        className="mt-6 space-y-4 border-t border-border-subtle pt-5"
        aria-label={t`This device`}
      >
        <PreferenceGroupHeading
          title={<Trans>This device</Trans>}
          description={<Trans>Saved on this device only</Trans>}
        />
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

function UsageSection() {
  return (
    <div>
      <SectionHeading
        title={<Trans>Credits</Trans>}
        description={<Trans>How much of your plan you have used this month.</Trans>}
      />

      <div className="space-y-5">
        <UsageCard variant="compact" />

        <Button asChild variant="outline">
          <Link to="/billing">
            <Trans>Manage billing</Trans>
          </Link>
        </Button>
      </div>
    </div>
  );
}

function PreferenceGroupHeading({
  title,
  description,
}: {
  title: ReactNode;
  description: ReactNode;
}) {
  return (
    <header>
      <h3 className="text-sm font-semibold text-foreground">{title}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{description}</p>
    </header>
  );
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
