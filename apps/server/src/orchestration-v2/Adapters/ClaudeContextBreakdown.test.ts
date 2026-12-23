import type { SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import { assert, describe, it } from "@effect/vitest";

import { claudeContextBreakdown } from "./ClaudeContextBreakdown.ts";

const usage = {
  categories: [
    { id: "messages", name: "Messages", tokens: 67_900, color: "", kind: "used" },
    {
      id: "mcp_tools_deferred",
      name: "MCP tools (deferred)",
      tokens: 154_800,
      color: "",
      kind: "deferred",
      isDeferred: true,
    },
    { name: "Free space", tokens: 261_500.4, color: "", kind: "free" },
  ],
  totalTokens: 138_500,
  maxTokens: 400_000,
  rawMaxTokens: 400_000,
  percentage: 35,
  gridRows: [],
  model: "claude-opus-4-7",
  memoryFiles: [{ path: "/repo/CLAUDE.md", type: "Project", tokens: 120 }],
  mcpTools: [
    { name: "mcp__claude-docs__guide", serverName: "claude-docs", tokens: 215, isLoaded: true },
    { name: "mcp__claude-docs__make_changes", serverName: "claude-docs", tokens: 151 },
    { name: "mcp__browser__find", serverName: "browser", tokens: 258, isLoaded: false },
  ],
  agents: [
    { agentType: "reviewer", source: "plugin", tokens: 50 },
    { agentType: "writer", source: "userSettings", tokens: 72 },
  ],
  skills: {
    totalSkills: 1,
    includedSkills: 1,
    tokens: 40,
    skillFrontmatter: [{ name: "pdf", source: "plugin", pluginName: "docs", tokens: 40 }],
  },
  deferredBuiltinTools: [
    { name: "WebFetch", tokens: 310, isLoaded: false },
    { name: "NotebookEdit", tokens: 620, isLoaded: false },
    { name: "TaskCreate", tokens: 410, isLoaded: true },
  ],
  autoCompactThreshold: 367_000,
  isAutoCompactEnabled: true,
  apiUsage: null,
} satisfies SDKControlGetContextUsageResponse;

describe("claudeContextBreakdown", () => {
  it("keeps Claude's rows and splits deferred MCP tools from loaded ones", () => {
    const breakdown = claudeContextBreakdown(usage, "2026-12-23T10:00:00.000Z");
    assert.deepStrictEqual(
      breakdown.categories.map(({ id, tokens, kind }) => [id, tokens, kind]),
      [
        ["messages", 67_900, "used"],
        ["mcp_tools_deferred", 154_800, "deferred"],
        [null, 261_500, "free"],
      ],
    );
    assert.deepStrictEqual(breakdown.mcpTools, [
      { name: "guide", group: "claude-docs", tokens: 215 },
      { name: "make_changes", group: "claude-docs", tokens: 151 },
    ]);
    assert.deepStrictEqual(breakdown.deferredMcpTools, [
      { name: "find", group: "browser", tokens: 258 },
    ]);
    assert.deepStrictEqual(breakdown.deferredSystemTools, [
      { name: "NotebookEdit", group: null, tokens: 620 },
      { name: "WebFetch", group: null, tokens: 310 },
    ]);
    assert.deepStrictEqual(
      breakdown.agents.map(({ name }) => name),
      ["writer", "reviewer"],
    );
    assert.deepStrictEqual(breakdown.skills, [{ name: "pdf", group: "docs", tokens: 40 }]);
    assert.strictEqual(breakdown.autoCompactThreshold, 367_000);
    assert.strictEqual(breakdown.maxTokens, 400_000);
  });

  it("reads an older CLI without the deferred built-in list as none", () => {
    const { deferredBuiltinTools: _omitted, ...older } = usage;
    const breakdown = claudeContextBreakdown(older, "2026-12-23T10:00:00.000Z");
    assert.deepStrictEqual(breakdown.deferredSystemTools, []);
  });

  it("reports no threshold with auto-compaction off", () => {
    const breakdown = claudeContextBreakdown(
      { ...usage, isAutoCompactEnabled: false },
      "2026-12-23T10:00:00.000Z",
    );
    assert.strictEqual(breakdown.autoCompactThreshold, null);
  });
});
