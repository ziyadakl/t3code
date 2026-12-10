import { msg } from "gt-i18n";
import { afterEach, describe, expect, it } from "@effect/vitest";

import { applyLanguage, m } from "../messages.ts";

describe("fork catalogs", () => {
  afterEach(async () => {
    await applyLanguage("en", []);
  });

  it("resolve the fork's strings over Upstream's catalog, which still resolves its own", async () => {
    await applyLanguage("de", []);
    expect(m(msg("Check computer access"))).toBe("Computerzugriff prüfen");
    expect(m(msg("Cancel"))).toBe("Abbrechen");
  });
});
