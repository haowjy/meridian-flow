import type { AccountSettings } from "@meridian/contracts/protocol";
import { createContext, useContext, useLayoutEffect, useState } from "react";
import { changeLocale, readLocaleSignals, resolveLocale } from "@/lib/i18n";
import { changeStatsForNerds } from "@/lib/stats-for-nerds";
import { changeUiTheme } from "@/lib/ui-theme";
import { useAccountEpochSignal } from "./account-context";
import { useAccountSettings } from "./useAccountSettings";

const AccountSettingsContext = createContext<ReturnType<typeof useAccountSettings> | null>(null);

export function AccountSettingsProvider({
  serverValue,
  serverReadGeneration,
  children,
}: {
  serverValue: AccountSettings | null;
  serverReadGeneration: number;
  children: React.ReactNode;
}) {
  const accountEpoch = useAccountEpochSignal();
  // Bump the remount key on account-epoch change; otherwise a previous account's confirmed settings can seed or drive the next account.
  const [epoch, setEpoch] = useState(accountEpoch);
  const [generation, setGeneration] = useState(0);
  if (epoch !== accountEpoch) {
    setEpoch(accountEpoch);
    setGeneration(generation + 1);
  }
  return (
    <AccountSettingsOwner
      key={generation}
      serverValue={serverValue}
      serverReadGeneration={serverReadGeneration}
    >
      {children}
    </AccountSettingsOwner>
  );
}

function AccountSettingsOwner({
  serverValue,
  serverReadGeneration,
  children,
}: {
  serverValue: AccountSettings | null;
  serverReadGeneration: number;
  children: React.ReactNode;
}) {
  const settings = useAccountSettings(serverValue, serverReadGeneration);
  useLayoutEffect(() => {
    changeUiTheme(settings.value.theme);
    changeLocale(
      settings.hasLocalLanguageIntent
        ? settings.value.language
        : resolveLocale(readLocaleSignals(), settings.value.language),
    );
    changeStatsForNerds(settings.value.statsForNerds);
  }, [settings.value]);
  return (
    <AccountSettingsContext.Provider value={settings}>{children}</AccountSettingsContext.Provider>
  );
}

export function useSharedAccountSettings(): ReturnType<typeof useAccountSettings> {
  const preference = useContext(AccountSettingsContext);
  if (!preference) {
    throw new Error("AccountSettingsProvider is required");
  }
  return preference;
}
