import type { SDKControlGetContextUsageResponse } from "@anthropic-ai/claude-agent-sdk";
import type {
  ProviderContextBreakdown,
  ProviderContextItem,
} from "@t3tools/contracts/contextBreakdown";

const tokens = (value: number) => (Number.isFinite(value) && value > 0 ? Math.round(value) : 0);

const byTokens = (items: ReadonlyArray<ProviderContextItem>) =>
  items.toSorted((a, b) => b.tokens - a.tokens);

// "mcp__claude-docs__make_changes" -> "make_changes"; the server is reported separately.
function mcpToolName(name: string, server: string) {
  const prefix = `mcp__${server}__`;
  if (name.startsWith(prefix)) return name.slice(prefix.length);
  const parts = name.split("__");
  return parts.length >= 3 ? parts.slice(2).join("__") : name;
}

/** Claude's get_context_usage reply as T3's wire shape: what /context shows, nothing else. */
export function claudeContextBreakdown(
  usage: SDKControlGetContextUsageResponse,
  measuredAt: string,
): ProviderContextBreakdown {
  const mcpTools = usage.mcpTools.map((tool) => ({
    item: {
      name: mcpToolName(tool.name, tool.serverName),
      group: tool.serverName,
      tokens: tokens(tool.tokens),
    },
    // Older CLIs omit isLoaded; their tools were all in the window.
    loaded: tool.isLoaded !== false,
  }));
  return {
    measuredAt,
    model: usage.model,
    totalTokens: tokens(usage.totalTokens),
    maxTokens: tokens(usage.rawMaxTokens || usage.maxTokens),
    autoCompactThreshold:
      usage.isAutoCompactEnabled && usage.autoCompactThreshold !== undefined
        ? tokens(usage.autoCompactThreshold)
        : null,
    categories: usage.categories.map((category) => ({
      id: category.id ?? null,
      name: category.name,
      tokens: tokens(category.tokens),
      kind: category.kind,
    })),
    mcpTools: byTokens(mcpTools.filter(({ loaded }) => loaded).map(({ item }) => item)),
    deferredMcpTools: byTokens(mcpTools.filter(({ loaded }) => !loaded).map(({ item }) => item)),
    deferredSystemTools: byTokens(
      (usage.deferredBuiltinTools ?? [])
        .filter((tool) => !tool.isLoaded)
        .map((tool) => ({ name: tool.name, group: null, tokens: tokens(tool.tokens) })),
    ),
    memoryFiles: byTokens(
      usage.memoryFiles.map((file) => ({
        name: file.path,
        group: file.type,
        tokens: tokens(file.tokens),
      })),
    ),
    agents: byTokens(
      usage.agents.map((agent) => ({
        name: agent.agentType,
        group: agent.source,
        tokens: tokens(agent.tokens),
      })),
    ),
    skills: byTokens(
      (usage.skills?.skillFrontmatter ?? []).map((skill) => ({
        name: skill.name,
        group: skill.pluginName ?? skill.source,
        tokens: tokens(skill.tokens),
      })),
    ),
  };
}
