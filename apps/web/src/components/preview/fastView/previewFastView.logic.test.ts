import { describe, expect, it } from "vite-plus/test";

import {
  acceptFastViewMessage,
  fastViewBlockedByMixedContent,
  fastViewEnterUrl,
  fastViewTarget,
} from "./previewFastView.logic";

describe("fastViewTarget", () => {
  it.each([
    [
      "http://localhost:5173/dashboard?tab=1#top",
      { hostname: "localhost", port: 5173, path: "/dashboard?tab=1#top" },
    ],
    ["http://127.0.0.1:3000/", { hostname: "127.0.0.1", port: 3000, path: "/" }],
    ["http://[::1]:8080/a", { hostname: "[::1]", port: 8080, path: "/a" }],
    ["http://localhost/", null],
    ["https://localhost:5173/", null],
    ["http://example.com:5173/", null],
    ["http://0.0.0.0:5173/", null],
    ["not a url", null],
  ])("%s", (url, expected) => {
    expect(fastViewTarget(url)).toEqual(expected);
  });
});

it("builds the enter URL with the ticket, the tab's path and the T3 page origin", () => {
  expect(
    fastViewEnterUrl({
      origin: "https://box.ts.net:10151",
      ticket: "t.k",
      path: "/dashboard?tab=1#top",
      parentOrigin: "https://box.ts.net:8443",
    }),
  ).toBe(
    "https://box.ts.net:10151/__t3/enter?ticket=t.k&to=%2Fdashboard%3Ftab%3D1%23top&parent=https%3A%2F%2Fbox.ts.net%3A8443",
  );
});

describe("fastViewBlockedByMixedContent", () => {
  it.each([
    ["https:", "http://192.168.1.4:10151", true],
    ["https:", "http://localhost:10151", false],
    ["https:", "http://127.0.0.1:10151", false],
    ["https:", "https://box.ts.net:10151", false],
    ["http:", "http://192.168.1.4:10151", false],
  ])("page %s, frame %s", (pageProtocol, origin, blocked) => {
    expect(fastViewBlockedByMixedContent(pageProtocol, origin)).toBe(blocked);
  });
});

describe("acceptFastViewMessage", () => {
  const frame = {} as MessageEventSource;
  const expected = {
    origin: "http://localhost:10151",
    source: frame,
    app: { hostname: "localhost", port: 5173 },
  };
  const location = {
    type: "t3-preview:location",
    url: "http://localhost:5173/a",
    title: "A",
    canGoBack: true,
  };

  const pick = {
    pageUrl: "http://localhost:5173/a",
    pageTitle: null,
    tagName: "li",
    label: "li.card",
    location: "ul > li.card",
    selector: "li.card:nth-of-type(2)",
    text: "Item",
    html: "<li>Item</li>",
    rect: { x: 1, y: 2, width: 3, height: 4 },
    viewport: { width: 400, height: 300 },
    theme: "dark",
    components: ["ListItem", "List"],
    source: { file: "src/List.tsx", line: 12, column: 5 },
  };
  const fromFrame = (data: unknown) => ({ origin: expected.origin, source: frame, data });

  it("accepts a location report, a pick and a cancelled pick from the framed page", () => {
    expect(acceptFastViewMessage(fromFrame(location), expected)).toEqual({
      type: "location",
      location: { url: "http://localhost:5173/a", title: "A", canGoBack: true, canGoForward: null },
    });
    expect(
      acceptFastViewMessage(fromFrame({ type: "t3-preview:pick", result: pick }), expected),
    ).toEqual({ type: "pick", pick });
    expect(
      acceptFastViewMessage(fromFrame({ type: "t3-preview:pick-cancelled" }), expected),
    ).toEqual({ type: "pick-cancelled" });
  });

  it("names the page with the loopback host the tab uses", () => {
    const tabOn127 = { ...expected, app: { hostname: "127.0.0.1", port: 5173 } };
    expect(acceptFastViewMessage(fromFrame(location), tabOn127)).toMatchObject({
      location: { url: "http://127.0.0.1:5173/a" },
    });
    expect(
      acceptFastViewMessage(fromFrame({ type: "t3-preview:pick", result: pick }), tabOn127),
    ).toEqual({ type: "pick", pick: { ...pick, pageUrl: "http://127.0.0.1:5173/a" } });
  });

  it.each([
    ["another origin", { origin: "http://localhost:9999", source: frame, data: location }],
    [
      "another window",
      { origin: expected.origin, source: {} as MessageEventSource, data: location },
    ],
    ["no source", { origin: expected.origin, source: null, data: location }],
    ["another type", { origin: expected.origin, source: frame, data: { ...location, type: "x" } }],
    [
      "a non-http url",
      { origin: expected.origin, source: frame, data: { ...location, url: "javascript:alert(1)" } },
    ],
    [
      "a pick missing its rect",
      fromFrame({ type: "t3-preview:pick", result: { ...pick, rect: null } }),
    ],
    [
      "a pick on the listener's own address",
      fromFrame({ type: "t3-preview:pick", result: { ...pick, pageUrl: `${expected.origin}/a` } }),
    ],
    ["a location on another host", fromFrame({ ...location, url: "https://evil.example/a" })],
    [
      "a location on another loopback port",
      fromFrame({ ...location, url: "http://localhost:22/" }),
    ],
    ["a location over https", fromFrame({ ...location, url: "https://localhost:5173/a" })],
    [
      "a pick on another host",
      fromFrame({ type: "t3-preview:pick", result: { ...pick, pageUrl: "http://evil.example/" } }),
    ],
  ])("rejects %s", (_label, event) => {
    expect(acceptFastViewMessage(event, expected)).toBeNull();
  });
});
