import { describe, expect, it } from "vite-plus/test";

import { forkCatalog } from "./i18n-overlay.ts";

describe("forkCatalog", () => {
  it("keeps only the keys Upstream lacks or translates differently", () => {
    const upstream = { same: "Gleich", tree: ["Hallo ", ["name"]], changed: "Alt", stale: "Weg" };
    const generated = {
      same: "Gleich",
      tree: ["Hallo ", ["name"]],
      changed: "Neu",
      added: "Nur im Fork",
    };
    expect(forkCatalog(generated, upstream)).toEqual({ changed: "Neu", added: "Nur im Fork" });
  });

  it("merging it back over Upstream's catalog gives the generated catalog", () => {
    const upstream = { a: "1", b: "2" };
    const generated = { a: "1", b: "3", c: "4" };
    expect({ ...upstream, ...forkCatalog(generated, upstream) }).toEqual(generated);
  });
});
