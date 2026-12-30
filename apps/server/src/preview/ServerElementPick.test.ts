// oxlint-disable effecttsgo/node-builtin-import -- A plain HTTP server gives the test page a real localhost URL.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  cancelElementPick,
  startElementPick,
  type ElementPickOutput,
} from "./ServerElementPick.ts";
import {
  buildReactPageFixture,
  reactPageHtml,
  removeReactPageFixture,
  TILE_DIV_COLUMN,
  TILE_DIV_LINE,
  type ReactPageFixture,
} from "../testUtils/reactPageFixture.ts";

const SAMPLE_PAGE = `<!doctype html><html><head><title>Pricing</title></head><body>
<main>
  <section class="pricing">
    <div class="card featured" data-v-abc123="" style="padding:24px">
      <h3>Pro plan</h3>
      <p class="price">$29/mo</p>
      <ul class="features"><li><span>Unlimited</span></li><li><span>Priority</span></li></ul>
      <button id="choose">Choose</button>
    </div>
  </section>
</main>
<script>window.pageClicks = 0; addEventListener("click", () => window.pageClicks++);
window.pageKeys = []; addEventListener("keydown", (event) => window.pageKeys.push(event.key));
addEventListener("keyup", (event) => window.pageKeys.push("up:" + event.key));</script>
</body></html>`;

// The extension's trimmed HTML: grandchildren deeper than two levels collapse to a comment.
const CARD_HTML = `<div class="card featured" style="padding:24px">
  <h3>Pro plan</h3>
  <p class="price">$29/mo</p>
  <ul class="features">
    <li>
      <!-- 1 more children -->
    </li>
    <li>
      <!-- 1 more children -->
    </li>
  </ul>
  <button id="choose">Choose</button>
</div>`;

describe("streamed tab element pick", () => {
  let server: NodeHttp.Server;
  let pageUrl: string;
  let browser: Browser;
  let page: Page;
  let cdp: CDPSession;
  const owner = {};
  const outputs: ElementPickOutput[] = [];
  const push = (output: ElementPickOutput) => void outputs.push(output);

  beforeAll(async () => {
    server = NodeHttp.createServer((_request, response) => {
      response.setHeader("content-type", "text/html");
      response.end(SAMPLE_PAGE);
    });
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    pageUrl = `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}/pricing`;
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser?.close();
    await new Promise((resolve) => server?.close(resolve));
  });
  beforeEach(async () => {
    outputs.length = 0;
    page = await browser.newPage({ viewport: { width: 1000, height: 700 } });
    await page.goto(pageUrl);
    cdp = await page.context().newCDPSession(page);
  });
  afterEach(async () => {
    await page.context().close();
  });

  // Wrapped, since an async function returning the pick's promise would wait for the pick.
  const arm = async (id: string) => {
    const answered = startElementPick(owner, cdp, id, push);
    await page.waitForSelector("[data-t3-element-pick-ui]", { state: "attached" });
    return { answered };
  };
  const cardCorner = async () => {
    const box = (await page.locator("div.card").boundingBox())!;
    return { x: box.x + 4, y: box.y + 4 };
  };
  const pageClicks = () => page.evaluate<number>("window.pageClicks");
  // The stream forwards a click as a press and a release at the hovered point.
  const pressAt = async (point: { x: number; y: number }) => {
    for (const type of ["mousePressed", "mouseReleased"] as const) {
      await cdp.send("Input.dispatchMouseEvent", { ...point, type, button: "left", clickCount: 1 });
    }
  };

  it("picks from the streamed tab's own document and reports its URL, never the app's", async () => {
    const { answered } = await arm("pick-1");
    const corner = await cardCorner();
    await page.mouse.move(corner.x, corner.y);
    await pressAt(corner);
    await answered;

    const card = (await page.locator("div.card").boundingBox())!;
    expect(outputs).toEqual([
      {
        _tag: "elementPick",
        id: "pick-1",
        pick: {
          pageUrl,
          pageTitle: "Pricing",
          tagName: "div",
          label: "div.card.featured",
          location: "main > section.pricing > div.card.featured",
          text: "Pro plan $29/mo Unlimited Priority Choose",
          html: CARD_HTML,
          rect: { x: card.x, y: card.y, width: card.width, height: card.height },
          viewport: { width: 1000, height: 700 },
          selector: "div.card.featured",
          theme: "light",
          components: [],
          source: null,
        },
      },
    ]);
    expect(outputs[0]!.pick!.pageUrl).toBe(page.url());
    // The page never saw the click, and the highlight left with the picker.
    expect(await pageClicks()).toBe(0);
    expect(await page.locator("[data-t3-element-pick-ui]").count()).toBe(0);
  });

  it("leaves a page without React as it was", async () => {
    const { answered } = await arm("pick-1");
    const corner = await cardCorner();
    await page.mouse.move(corner.x, corner.y);
    await pressAt(corner);
    await answered;

    expect(outputs[0]!.pick!.components).toEqual([]);
    expect(await page.evaluate("typeof window.__REACT_DEVTOOLS_GLOBAL_HOOK__")).toBe("undefined");
    expect(await page.evaluate(`Object.hasOwn(window, "hasOwnProperty")`)).toBe(false);
  });

  it("walks to the parent with ArrowUp and ends with null on Escape", async () => {
    let { answered } = await arm("pick-1");
    const price = (await page.locator("p.price").boundingBox())!;
    const point = { x: price.x + 2, y: price.y + 2 };
    await page.mouse.move(point.x, point.y);
    await page.keyboard.press("ArrowUp");
    await pressAt(point);
    await answered;
    expect(outputs[0]!.pick!.label).toBe("div.card.featured");

    ({ answered } = await arm("pick-2"));
    await page.keyboard.press("Escape");
    await answered;
    expect(outputs[1]).toEqual({ _tag: "elementPick", id: "pick-2", pick: null });
    // Neither half of the arrow or Escape presses reached the page.
    expect(await page.evaluate<string[]>("window.pageKeys")).toEqual([]);
  });

  it("picks the highlighted element on Enter, after ArrowUp twice, and keeps Enter and its keyup from the page", async () => {
    const { answered } = await arm("pick-1");
    const price = (await page.locator("p.price").boundingBox())!;
    await page.mouse.move(price.x + 2, price.y + 2);
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("ArrowUp");
    await page.keyboard.press("Enter");
    await answered;

    expect(outputs).toHaveLength(1);
    expect(outputs[0]!.pick!.label).toBe("section.pricing");
    expect(outputs[0]!.pick!.location).toBe("main > section.pricing");
    expect(await page.evaluate<string[]>("window.pageKeys")).toEqual([]);
    expect(await page.locator("[data-t3-element-pick-ui]").count()).toBe(0);
  });

  it("reports the theme and a selector only the picked element matches", async () => {
    await page.emulateMedia({ colorScheme: "dark" });
    const { answered } = await arm("pick-1");
    const item = (await page.locator("li").nth(1).boundingBox())!;
    const point = { x: item.x + 2, y: item.y + 2 };
    await page.mouse.move(point.x, point.y);
    await pressAt(point);
    await answered;

    const pick = outputs[0]!.pick!;
    expect(pick.theme).toBe("dark");
    expect(pick.selector).toBe("li:nth-of-type(2) > span");
    expect(await page.locator(pick.selector!).count()).toBe(1);
    expect(await page.locator(pick.selector!).textContent()).toBe("Priority");
    // An id is enough on its own.
    const { answered: second } = await arm("pick-2");
    const button = (await page.locator("#choose").boundingBox())!;
    await page.mouse.move(button.x + 2, button.y + 2);
    await pressAt({ x: button.x + 2, y: button.y + 2 });
    await second;
    expect(outputs[1]!.pick!.selector).toBe("#choose");
  });

  it("gives clicks back to the page once cancelled", async () => {
    const { answered } = await arm("pick-1");
    await cancelElementPick(owner);
    await answered;
    expect(outputs).toEqual([{ _tag: "elementPick", id: "pick-1", pick: null }]);

    await page.mouse.click(10, 10);
    expect(await pageClicks()).toBe(1);
    expect(await page.locator("[data-t3-element-pick-ui]").count()).toBe(0);
  });
});

describe("streamed tab element pick in a React app", () => {
  let browser: Browser;
  const servers: NodeHttp.Server[] = [];
  const fixtures: ReactPageFixture[] = [];

  // Serves the app the way its dev server or `next start` would: page, script, and map if any.
  const serve = async (fixture: ReactPageFixture) => {
    const server = NodeHttp.createServer((request, response) => {
      if (request.url === "/app.js") {
        response.setHeader("content-type", "text/javascript");
        response.end(fixture.script);
      } else if (request.url === "/app.js.map" && fixture.sourceMap) {
        response.setHeader("content-type", "application/json");
        response.end(fixture.sourceMap);
      } else if (request.url === "/tracker") {
        response.setHeader("content-type", "text/html");
        response.end(reactPageHtml(fixture.mode));
      } else {
        response.statusCode = 404;
        response.end();
      }
    });
    servers.push(server);
    await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
    return `http://127.0.0.1:${(server.address() as NodeNet.AddressInfo).port}/tracker`;
  };

  const openTracker = async (fixture: ReactPageFixture) => {
    fixtures.push(fixture);
    const page = await browser.newPage({ viewport: { width: 900, height: 600 } });
    await page.goto(await serve(fixture));
    const tile = page.locator("div.border").first();
    await tile.waitFor();
    const cdp = await page.context().newCDPSession(page);
    const outputs: ElementPickOutput[] = [];
    const pickTile = async () => {
      const id = `pick-${outputs.length + 1}`;
      const answered = startElementPick({}, cdp, id, (output) => void outputs.push(output));
      await page.waitForSelector("[data-t3-element-pick-ui]", { state: "attached" });
      const box = (await tile.boundingBox())!;
      await page.mouse.move(box.x + 2, box.y + 2);
      await page.mouse.click(box.x + 2, box.y + 2);
      await answered;
      return outputs.at(-1)!.pick!;
    };
    return { page, pickTile };
  };

  const pickFirstTile = async (fixture: ReactPageFixture) => {
    const { page, pickTile } = await openTracker(fixture);
    const pick = await pickTile();
    await page.context().close();
    return pick;
  };

  beforeAll(async () => {
    browser = await chromium.launch({ headless: true });
  });
  afterAll(async () => {
    await browser?.close();
    for (const server of servers) await new Promise((resolve) => server.close(resolve));
    for (const fixture of fixtures) await removeReactPageFixture(fixture);
  });

  it("names the components from the element up and the line that renders it", async () => {
    const fixture = await buildReactPageFixture("development");
    const pick = await pickFirstTile(fixture);

    // Providers, StrictMode and Suspense are framework plumbing, not where the tile lives.
    expect(pick.components).toEqual(["ClosedVolumeTile", "TileGrid", "TrackerPage"]);
    expect(pick.source).toEqual({
      file: `${fixture.root}/app/tracker/Tile.tsx`,
      line: TILE_DIV_LINE,
      column: TILE_DIV_COLUMN,
    });
    expect(pick.theme).toBe("dark");
    expect(pick.selector).toBe("section.tiles > div:nth-of-type(1)");
  });

  it("hooks into React once per page, however many picks", async () => {
    const { page, pickTile } = await openTracker(await buildReactPageFixture("development"));
    // Counts every time something replaces the hook's commit callback.
    await page.evaluate(`(() => {
      const hook = window.__REACT_DEVTOOLS_GLOBAL_HOOK__;
      let commit = hook.onCommitFiberRoot;
      window.commitHookSets = 0;
      Object.defineProperty(hook, "onCommitFiberRoot", {
        configurable: true,
        get: () => commit,
        set: (value) => { window.commitHookSets++; commit = value; },
      });
    })()`);
    for (let i = 0; i < 3; i++) {
      expect((await pickTile()).components).toEqual([
        "ClosedVolumeTile",
        "TileGrid",
        "TrackerPage",
      ]);
    }
    expect(await page.evaluate<number>("window.commitHookSets")).toBeLessThanOrEqual(1);
    await page.context().close();
  });

  it("leaves components and source out of a production build", async () => {
    const pick = await pickFirstTile(await buildReactPageFixture("production"));

    expect(pick.components).toEqual([]);
    expect(pick.source).toBe(null);
    expect(pick.label).toBe("div.border.transition-colors");
  });
});
