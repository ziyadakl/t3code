// @effect-diagnostics nodeBuiltinImport:off - A plain HTTP server gives the test page a real localhost URL.
import * as NodeHttp from "node:http";
import type * as NodeNet from "node:net";

import { chromium, type Browser, type CDPSession, type Page } from "playwright-core";
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it } from "vite-plus/test";

import {
  cancelElementPick,
  startElementPick,
  type ElementPickOutput,
} from "./ServerElementPick.ts";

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
window.pageKeys = []; addEventListener("keydown", (event) => window.pageKeys.push(event.key));</script>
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
        },
      },
    ]);
    expect(outputs[0]!.pick!.pageUrl).toBe(page.url());
    // The page never saw the click, and the highlight left with the picker.
    expect(await pageClicks()).toBe(0);
    expect(await page.locator("[data-t3-element-pick-ui]").count()).toBe(0);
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
  });

  it("picks the highlighted element on Enter, after ArrowUp twice, and keeps Enter from the page", async () => {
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
