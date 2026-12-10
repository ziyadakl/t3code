// The fork's own strings, kept out of Upstream's catalogs so a sync never conflicts on them.
// Regenerate with `node scripts/custom/i18n-overlay.ts generate`.
const FORK_CATALOGS: Readonly<Record<string, () => Promise<{ readonly default: object }>>> = {
  de: () => import("./translations/de.json", { with: { type: "json" } }),
  es: () => import("./translations/es.json", { with: { type: "json" } }),
  fr: () => import("./translations/fr.json", { with: { type: "json" } }),
  ja: () => import("./translations/ja.json", { with: { type: "json" } }),
  ko: () => import("./translations/ko.json", { with: { type: "json" } }),
  pl: () => import("./translations/pl.json", { with: { type: "json" } }),
  "pt-BR": () => import("./translations/pt-BR.json", { with: { type: "json" } }),
  ru: () => import("./translations/ru.json", { with: { type: "json" } }),
  sv: () => import("./translations/sv.json", { with: { type: "json" } }),
  zh: () => import("./translations/zh.json", { with: { type: "json" } }),
};

export async function withForkTranslations(locale: string, upstream: unknown): Promise<unknown> {
  const fork = await FORK_CATALOGS[locale]?.();
  return { ...(upstream as object), ...fork?.default };
}
