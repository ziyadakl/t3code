import { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import { expect, it, vi } from "vite-plus/test";

import { render } from "../../../test/render";
import { ThreadDetailsCacheRow } from "./ThreadDetailsCacheRow";

const expiresAtMs = Date.parse("2026-12-24T01:00:00.000Z");
const setSecondsLeft = (seconds: number) => vi.setSystemTime(expiresAtMs - seconds * 1000);

it("counts minutes, then seconds, then reads Expired", async () => {
  using clock = new DisposableStack();
  clock.defer(() => vi.useRealTimers());
  setSecondsLeft(52 * 60 + 30);
  await using screen = await render(
    <div className="grid w-[280px] grid-cols-[auto_minmax(3rem,1fr)_auto] gap-x-3 text-xs">
      <ThreadDetailsCacheRow
        cache={{ expiresAt: "2026-12-24T01:00:00.000Z", ttlMs: 60 * 60_000 }}
        usedTokens={138_000}
        environmentId={EnvironmentId.make("local")}
      />
    </div>,
  );
  await expect.element(screen.getByLabelText("Cache: 52m")).toBeVisible();

  // The shared clock picks each new time up on its next tick, without a rerender.
  setSecondsLeft(102);
  await expect.element(screen.getByLabelText("Cache: 1:42"), { timeout: 5_000 }).toBeVisible();

  setSecondsLeft(0);
  await expect.element(screen.getByLabelText("Cache: Expired"), { timeout: 5_000 }).toBeVisible();
});
