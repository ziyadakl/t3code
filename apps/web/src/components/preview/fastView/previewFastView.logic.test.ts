import { describe, expect, it } from "vite-plus/test";

import {
  acceptFastViewMessage,
  fastViewBlockedByMixedContent,
  fastViewEnterUrl,
  fastViewTarget,
} from "./previewFastView.logic";

describe("fastViewTarget", () => {
  it.each([
    ["http://localhost:5173/dashboard?tab=1#top", { port: 5173, path: "/dashboard?tab=1#top" }],
    ["http://127.0.0.1:3000/", { port: 3000, path: "/" }],
    ["http://[::1]:8080/a", { port: 8080, path: "/a" }],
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
  const expected = { origin: "http://localhost:10151", source: frame };
  const location = {
    type: "t3-preview:location",
    url: "http://localhost:5173/a",
    title: "A",
    canGoBack: true,
  };

  it("accepts a location report from the framed page", () => {
    expect(
      acceptFastViewMessage({ origin: expected.origin, source: frame, data: location }, expected),
    ).toEqual({ url: "http://localhost:5173/a", title: "A", canGoBack: true, canGoForward: null });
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
  ])("rejects %s", (_label, event) => {
    expect(acceptFastViewMessage(event, expected)).toBeNull();
  });
});
