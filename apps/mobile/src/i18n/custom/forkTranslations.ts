// The fork's own strings, kept out of Upstream's catalogs so a sync never conflicts on them.
// Regenerate with `node scripts/custom/i18n-overlay.ts generate`. Required on demand, as
// I18nProvider's catalogs are.
const FORK_CATALOGS: Readonly<Record<string, () => object>> = {
  es: () => require("./translations/es.json"),
  zh: () => require("./translations/zh.json"),
  "pt-BR": () => require("./translations/pt-BR.json"),
  fr: () => require("./translations/fr.json"),
  de: () => require("./translations/de.json"),
  ja: () => require("./translations/ja.json"),
  ko: () => require("./translations/ko.json"),
  pl: () => require("./translations/pl.json"),
  ru: () => require("./translations/ru.json"),
  sv: () => require("./translations/sv.json"),
};

export function withForkTranslations(locale: string, upstream: unknown): unknown {
  return { ...(upstream as object), ...FORK_CATALOGS[locale]?.() };
}
