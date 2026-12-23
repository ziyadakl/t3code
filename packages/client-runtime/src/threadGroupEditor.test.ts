import { expect, it } from "vite-plus/test";

import { groupIconSvg } from "./threadGroupEditor.ts";

const svg = (name: string) => groupIconSvg({ kind: "lucide", name, color: "red" });

it("draws each picked icon in its color", () => {
  expect(svg("truck-electric")).toContain('stroke="#ef4444"');
  expect(svg("truck-electric")).not.toBe(svg("moon"));
  expect(svg("truck-electric")).not.toBe(svg("folder-code"));
});

it("draws an icon saved under its old name", () => {
  expect(svg("code-2")).toBe(svg("code-xml"));
});

it("draws a folder for a name it does not know", () => {
  expect(svg("no-such-icon")).toBe(svg("folder-code"));
});
