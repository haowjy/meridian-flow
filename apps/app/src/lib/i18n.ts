import { i18n, type Messages } from "@lingui/core";
import { type CompiledMessage, compileMessage } from "@lingui/message-utils/compileMessage";
import { ACCOUNT_LANGUAGES, type AccountLanguage } from "@meridian/contracts/preferences";
import { messages as zhMessages } from "@/locales/zh/messages.po";
import { readAccountSettingsCache } from "./account-settings-cache";

// English renders the source text the macros keep in each descriptor, so it has no catalog
const CATALOGS = {
  en: {},
  zh: zhMessages,
} satisfies Record<AccountLanguage, Messages>;

export type SupportedLocale = AccountLanguage;

export const DEFAULT_LOCALE: SupportedLocale = "en";

// Lingui installs a compiler only outside production, and `i18n._` reruns it on every call whose
// message is a string (English, and strings newer than the zh catalog), so compile each once.
// Keys are source text, so the map stays bounded only while `i18n._` gets descriptors, never runtime text
const compiledMessages = new Map<string, CompiledMessage>();
i18n.setMessagesCompiler((message) => {
  let compiled = compiledMessages.get(message);
  if (!compiled) {
    compiled = compileMessage(message);
    compiledMessages.set(message, compiled);
  }
  return compiled;
});
i18n.load(CATALOGS);
i18n.activate(DEFAULT_LOCALE);

function isSupportedLocale(val: string): val is SupportedLocale {
  return ACCOUNT_LANGUAGES.some((locale) => locale === val);
}

function readNavigatorLocale(): SupportedLocale | null {
  if (typeof navigator === "undefined") return null;
  const candidates = navigator.languages ?? (navigator.language ? [navigator.language] : []);
  for (const tag of candidates) {
    const primary = tag.toLowerCase().split("-")[0];
    if (primary && isSupportedLocale(primary)) return primary;
  }
  return null;
}

export function resolveLocale(_request?: unknown): SupportedLocale {
  if (typeof window !== "undefined") {
    return (
      resolveQueryLocale() ??
      readAccountSettingsCache()?.language ??
      readNavigatorLocale() ??
      DEFAULT_LOCALE
    );
  }
  return DEFAULT_LOCALE;
}

export function activateLocale(locale: SupportedLocale): void {
  if (i18n.locale === locale) return;
  i18n.activate(locale);
}

const LOCALE_LABELS: Record<SupportedLocale, string> = { en: "English", zh: "中文" };
export const SUPPORTED_LOCALES = ACCOUNT_LANGUAGES.map((code) => ({
  code,
  label: LOCALE_LABELS[code],
}));

export function changeLocale(locale: SupportedLocale): void {
  activateLocale(locale);
  if (typeof document !== "undefined") {
    document.documentElement.lang = locale;
  }
}

export { i18n };

export function resolveQueryLocale(): SupportedLocale | null {
  if (typeof window === "undefined") return null;
  const locale = new URLSearchParams(window.location.search).get("locale");
  return locale && isSupportedLocale(locale) ? locale : null;
}
