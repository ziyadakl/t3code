import type { ProviderContextBreakdown } from "@t3tools/contracts/contextBreakdown";
import { ProviderDriverKind } from "@t3tools/contracts/providerInstance";
import { describe, expect, it } from "vite-plus/test";

import {
  autoCompactPresets,
  reportedAutoCompactWindow,
  deriveContextBreakdownView,
  formatContextBreakdownTokens,
  instanceAutoCompactWindow,
  withAutoCompactWindow,
} from "./contextBreakdown.ts";

const item = (name: string, tokens: number, group: string | null = null) => ({
  name,
  group,
  tokens,
});

const breakdown: ProviderContextBreakdown = {
  measuredAt: "2026-12-23T10:00:00.000Z",
  model: "claude-opus-4-7",
  totalTokens: 138_500,
  maxTokens: 400_000,
  autoCompactThreshold: 367_000,
  categories: [
    { id: "system_prompt", name: "System prompt", tokens: 11_100, kind: "used" },
    { id: "custom_agents", name: "Custom agents", tokens: 300, kind: "used" },
    { id: "messages", name: "Messages", tokens: 67_900, kind: "used" },
    { id: "mcp_instructions", name: "MCP server instructions", tokens: 0, kind: "used" },
    { id: "mcp_tools_deferred", name: "MCP tools (deferred)", tokens: 154_800, kind: "deferred" },
    {
      id: "system_tools_deferred",
      name: "System tools (deferred)",
      tokens: 9_400,
      kind: "deferred",
    },
    { id: "autocompact_buffer", name: "Autocompact buffer", tokens: 33_000, kind: "buffer" },
    { id: "free_space", name: "Free space", tokens: 261_500, kind: "free" },
  ],
  mcpTools: [item("guide", 215, "Claude Docs")],
  deferredMcpTools: [item("find", 258, "Browser"), item("fill", 387, "Browser")],
  deferredSystemTools: [item("NotebookEdit", 620)],
  memoryFiles: [item("/repo/CLAUDE.md", 1_200, "Project")],
  agents: [item("reviewer", 72, "plugin")],
  skills: [],
};

describe("deriveContextBreakdownView", () => {
  const view = deriveContextBreakdownView(breakdown);

  it("sorts in-window rows by tokens, hides empty ones, and gives each its share", () => {
    expect(view.used.map((row) => [row.id, row.tokens, row.percent])).toEqual([
      ["messages", 67_900, 17],
      ["system_prompt", 11_100, 2.8],
      ["custom_agents", 300, 0.1],
    ]);
    expect(view.usedPercent).toBe(35);
  });

  it("lists free space before the reserve and leaves deferred rows without a share", () => {
    expect(view.reserve.map((row) => row.id)).toEqual(["free_space", "autocompact_buffer"]);
    expect(view.reserve[0]?.percent).toBe(65.4);
    expect(view.deferred.map((row) => [row.id, row.percent])).toEqual([
      ["mcp_tools_deferred", null],
      ["system_tools_deferred", null],
    ]);
  });

  it("links rows to their lists and counts each list", () => {
    expect(view.used.find((row) => row.id === "custom_agents")?.section).toBe("agents");
    expect(view.used.find((row) => row.id === "messages")?.section).toBeNull();
    expect(view.deferred.map((row) => row.section)).toEqual([
      "deferredMcpTools",
      "deferredSystemTools",
    ]);
    expect(view.sections.map((section) => [section.key, section.count])).toEqual([
      ["mcpTools", 1],
      ["memoryFiles", 1],
      ["agents", 1],
      ["deferredMcpTools", 2],
      ["deferredSystemTools", 1],
    ]);
    expect(view.sections.at(-1)?.items[0]?.label).toBe("NotebookEdit");
    expect(view.sections[0]?.items[0]?.label).toBe("Claude Docs · guide");
    expect(view.sections[1]?.items[0]).toMatchObject({
      label: "Project · CLAUDE.md",
      title: "/repo/CLAUDE.md",
    });
  });
});

describe("formatContextBreakdownTokens", () => {
  it("prints counts the way Claude's panel does", () => {
    expect(
      [300, 1_100, 2_000, 67_890, 138_500, 400_000, 1_000_000].map((value) =>
        formatContextBreakdownTokens(value, "en-US"),
      ),
    ).toEqual(["300", "1.1K", "2K", "67.9K", "138.5K", "400K", "1M"]);
  });
});

describe("auto-compact window", () => {
  it("offers presets below the model's window", () => {
    expect(autoCompactPresets(400_000)).toEqual([100_000, 200_000, 300_000]);
    expect(autoCompactPresets(200_000)).toEqual([100_000]);
    expect(autoCompactPresets(null)).toEqual([]);
  });

  it("reads a smaller window Claude reports from its threshold", () => {
    // Claude Code 2.1.305 reports a 150,000 window as a 117,000 threshold.
    expect(reportedAutoCompactWindow({ maxTokens: 400_000, autoCompactThreshold: 117_000 })).toBe(
      150_000,
    );
    expect(
      reportedAutoCompactWindow({ maxTokens: 400_000, autoCompactThreshold: 367_000 }),
    ).toBeNull();
    expect(
      reportedAutoCompactWindow({ maxTokens: 400_000, autoCompactThreshold: null }),
    ).toBeNull();
    expect(reportedAutoCompactWindow(null)).toBeNull();
  });

  it("changes only the instance's window and clears it back to Claude's default", () => {
    const driver = ProviderDriverKind.make("claudeAgent");
    const instance = { driver, config: { launchArgs: "--x", autoCompactWindow: "300000" } };
    expect(instanceAutoCompactWindow(instance)).toBe(300_000);
    expect(withAutoCompactWindow(instance, driver, 200_000).config).toEqual({
      launchArgs: "--x",
      autoCompactWindow: "200000",
    });
    expect(withAutoCompactWindow(instance, driver, null).config).toEqual({ launchArgs: "--x" });
    expect(withAutoCompactWindow(undefined, driver, 100_000)).toEqual({
      driver,
      config: { autoCompactWindow: "100000" },
    });
  });
});
