import { i18n, type Messages } from "@lingui/core";
import { type CompiledMessage, compileMessage } from "@lingui/message-utils/compileMessage";
import { ACCOUNT_LANGUAGES, type AccountLanguage } from "@meridian/contracts/preferences";
import { messages as zhMessages } from "@/locales/zh/messages.po";

// English renders the source text the macros keep in each descriptor, so it has no catalog
const CATALOGS = {
  en: {},
  zh: zhMessages,
} satisfies Record<AccountLanguage, Messages>;

export type SupportedLocale = AccountLanguage;

export const DEFAULT_LOCALE: SupportedLocale = "en";

export type LocaleSignals = {
  queryLocale: SupportedLocale | null;
  browserLocale: SupportedLocale | null;
};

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

function matchLocaleTags(tags: readonly string[]): SupportedLocale | null {
  for (const tag of tags) {
    const primary = tag.trim().toLowerCase().split("-")[0];
    if (primary && isSupportedLocale(primary)) return primary;
  }
  return null;
}

export function parseAcceptLanguage(header: string | null | undefined): SupportedLocale | null {
  if (!header) return null;
  const candidates = header
    .split(",")
    .map((part, index) => {
      const [rawTag, ...params] = part.trim().split(";");
      const tag = rawTag?.trim() ?? "";
      let q = 1;
      for (const param of params) {
        const [key, value] = param.trim().split("=");
        if (key?.trim().toLowerCase() === "q" && value !== undefined) {
          const parsed = Number(value.trim());
          q = Number.isFinite(parsed) && parsed >= 0 && parsed <= 1 ? parsed : 0;
        }
      }
      return { tag, q, index };
    })
    .filter((entry) => entry.tag.length > 0 && entry.q > 0)
    .sort((a, b) => b.q - a.q || a.index - b.index)
    .map((entry) => entry.tag);
  return matchLocaleTags(candidates);
}

function readNavigatorLocale(): SupportedLocale | null {
  if (typeof navigator === "undefined") return null;
  const candidates = navigator.languages ?? (navigator.language ? [navigator.language] : []);
  return matchLocaleTags(candidates);
}

export function readLocaleSignals(request?: Request): LocaleSignals {
  if (request) {
    return {
      queryLocale: resolveQueryLocale(new URL(request.url).search),
      browserLocale: parseAcceptLanguage(request.headers.get("accept-language")),
    };
  }
  return {
    queryLocale: resolveQueryLocale(),
    browserLocale: readNavigatorLocale(),
  };
}

export function resolveLocale(
  signals?: LocaleSignals,
  accountLanguage?: SupportedLocale | null,
): SupportedLocale {
  return signals?.queryLocale ?? accountLanguage ?? signals?.browserLocale ?? DEFAULT_LOCALE;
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

export function resolveQueryLocale(search?: string): SupportedLocale | null {
  const raw = search ?? (typeof window !== "undefined" ? window.location.search : undefined);
  if (!raw) return null;
  const locale = new URLSearchParams(raw).get("locale");
  return locale && isSupportedLocale(locale) ? locale : null;
}
