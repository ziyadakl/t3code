// The fork's own strings, kept out of Upstream's catalogs so a sync never conflicts on them.
// Regenerate with `node scripts/custom/i18n-overlay.ts generate`.
export async function withForkTranslations(locale: string, upstream: unknown): Promise<unknown> {
  const fork: { default: object } = await import(`./translations/${locale}.json`);
  return { ...(upstream as object), ...fork.default };
}
