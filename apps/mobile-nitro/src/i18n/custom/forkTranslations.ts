// The fork's own strings for apps/mobile's catalogs, kept out of Upstream's catalogs so a sync never
// conflicts on them. Regenerate with `node scripts/custom/i18n-overlay.ts generate`.
const FORK_CATALOGS: Readonly<Record<string, () => Promise<{ readonly default: object }>>> = {
  de: () =>
    import("../../../../mobile/src/i18n/custom/translations/de.json", { with: { type: "json" } }),
  es: () =>
    import("../../../../mobile/src/i18n/custom/translations/es.json", { with: { type: "json" } }),
  fr: () =>
    import("../../../../mobile/src/i18n/custom/translations/fr.json", { with: { type: "json" } }),
  ja: () =>
    import("../../../../mobile/src/i18n/custom/translations/ja.json", { with: { type: "json" } }),
  ko: () =>
    import("../../../../mobile/src/i18n/custom/translations/ko.json", { with: { type: "json" } }),
  pl: () =>
    import("../../../../mobile/src/i18n/custom/translations/pl.json", { with: { type: "json" } }),
  "pt-BR": () =>
    import("../../../../mobile/src/i18n/custom/translations/pt-BR.json", {
      with: { type: "json" },
    }),
  ru: () =>
    import("../../../../mobile/src/i18n/custom/translations/ru.json", { with: { type: "json" } }),
  sv: () =>
    import("../../../../mobile/src/i18n/custom/translations/sv.json", { with: { type: "json" } }),
  zh: () =>
    import("../../../../mobile/src/i18n/custom/translations/zh.json", { with: { type: "json" } }),
};

export async function withForkTranslations(locale: string, upstream: unknown): Promise<unknown> {
  const fork = await FORK_CATALOGS[locale]?.();
  return { ...(upstream as object), ...fork?.default };
}
