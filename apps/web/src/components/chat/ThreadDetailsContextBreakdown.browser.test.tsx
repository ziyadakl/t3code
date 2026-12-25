import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { ProviderContextBreakdown } from "@t3tools/contracts/contextBreakdown";
import { ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { deriveContextBreakdownView } from "@t3tools/client-runtime/state/context-breakdown";
import type { ContextWindowSnapshot } from "@t3tools/client-runtime/state/context-window";
import { expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { Popover } from "../ui/popover";
import {
  ContextBreakdownBody,
  ThreadDetailsContextBreakdown,
} from "./ThreadDetailsContextBreakdown";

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
    { id: "custom_agents", name: "Custom agents", tokens: 300, kind: "used" },
    { id: "messages", name: "Messages", tokens: 67_900, kind: "used" },
    { id: "mcp_tools_deferred", name: "MCP tools (deferred)", tokens: 154_800, kind: "deferred" },
    { id: "free_space", name: "Free space", tokens: 261_500, kind: "free" },
  ],
  mcpTools: [item("Guide", 215, "Claude Docs")],
  deferredMcpTools: [],
  deferredSystemTools: [],
  memoryFiles: [],
  agents: [item("impeccable:impeccable-finish-reviewer", 72, "plugin")],
  skills: [],
};

it("lists rows largest first, dashes deferred rows, and opens a list from its row", async () => {
  await using screen = await render(
    <ContextBreakdownBody
      view={deriveContextBreakdownView(breakdown)}
      loading={false}
      autoCompact={null}
      note={null}
      locale="en-US"
    />,
  );
  const text = screen.container.textContent ?? "";
  expect(text).toContain("35% used");
  expect(text).toContain("138.5K / 400K");
  expect(text.indexOf("Messages")).toBeLessThan(text.indexOf("Custom agents"));
  expect(text).toContain("17.0%");
  expect(text).toContain("65.4%");
  expect(text).toContain("Not loaded");

  await expect
    .element(screen.getByText("impeccable:impeccable-finish-reviewer"))
    .not.toBeInTheDocument();
  await screen.getByRole("button", { name: /Custom agents\s*300/ }).click();
  await expect.element(screen.getByText("impeccable:impeccable-finish-reviewer")).toBeVisible();
});

it("opens the deferred MCP and system tool lists from their rows", async () => {
  await using screen = await render(
    <ContextBreakdownBody
      view={deriveContextBreakdownView({
        ...breakdown,
        categories: [
          ...breakdown.categories,
          {
            id: "system_tools_deferred",
            name: "System tools (deferred)",
            tokens: 9_400,
            kind: "deferred",
          },
        ],
        deferredMcpTools: [item("find", 258, "Browser")],
        deferredSystemTools: [item("NotebookEdit", 620)],
      })}
      loading={false}
      autoCompact={null}
      note={null}
      locale="en-US"
    />,
  );

  await expect.element(screen.getByText("Browser · find")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: /MCP tools \(deferred\)\s*154\.8K/ }).click();
  await expect.element(screen.getByText("Browser · find")).toBeVisible();

  await expect.element(screen.getByText("NotebookEdit")).not.toBeInTheDocument();
  const systemRow = screen.getByRole("button", { name: /System tools \(deferred\)\s*9\.4K/ });
  await systemRow.hover();
  await expect.element(page.getByText("View deferred system tools")).toBeVisible();
  await systemRow.click();
  await expect.element(screen.getByText("NotebookEdit")).toBeVisible();
});

it("leaves a deferred row plain when its list is empty", async () => {
  await using screen = await render(
    <ContextBreakdownBody
      view={deriveContextBreakdownView(breakdown)}
      loading={false}
      autoCompact={null}
      note={null}
      locale="en-US"
    />,
  );
  await expect
    .element(screen.getByRole("button", { name: /MCP tools \(deferred\)/ }))
    .not.toBeInTheDocument();
});

it("shows totals and one line for a thread whose agent has no breakdown", async () => {
  const usage = {
    usedTokens: 221_000,
    maxTokens: 1_000_000,
    usedPercentage: 22,
  } as ContextWindowSnapshot;
  await using _screen = await render(
    <Popover open>
      <ThreadDetailsContextBreakdown
        usage={usage}
        target={{
          environmentId: EnvironmentId.make("environment"),
          threadId: ThreadId.make("thread"),
          providerInstanceId: ProviderInstanceId.make("codex"),
          driver: ProviderDriverKind.make("codex"),
        }}
      />
    </Popover>,
  );
  await expect.element(page.getByText("22% used")).toBeVisible();
  await expect.element(page.getByText("221K / 1M")).toBeVisible();
  await expect
    .element(page.getByText("A breakdown is only available for Claude threads."))
    .toBeVisible();
});
