import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import { expect, it } from "vite-plus/test";

import { previewThreads } from "../threadRowPreviewThreads.ts";
// Import through the same entry as the apps so threadList.ts initializes before threadListLayout.ts.
import { buildThreadListItems, buildThreadListRowItems } from "./threadList.ts";
import {
  groupActiveThreads,
  insertProjectGroupHeaders,
  projectGroupHeadersEqual,
  type ThreadListProjectGroupRow,
} from "./threadListProjectGroups.ts";

const NOW = "2026-06-02T00:00:00.000Z";
const mac = EnvironmentId.make("mac");
const vps = EnvironmentId.make("vps");
const [sample] = previewThreads({
  environmentId: mac,
  providerInstanceId: ProviderInstanceId.make("codex"),
  now: Date.parse(NOW),
  random: null,
});

function thread(
  id: string,
  minute: number,
  overrides: Partial<NonNullable<typeof sample>["thread"]> = {},
) {
  return {
    ...sample!.thread,
    id: ThreadId.make(id),
    projectId: ProjectId.make("app"),
    createdAt: `2026-06-01T00:0${minute}:00.000Z`,
    unsettledAt: null,
    activeOrderKey: null,
    pinnedAt: null,
    settledOverride: null,
    snoozedUntil: null,
    latestRun: null,
    runtime: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    ...overrides,
  };
}

const threads = [
  thread("pinned", 1, { pinnedAt: NOW }),
  thread("app-on-mac", 2),
  thread("app-on-vps", 5, { environmentId: vps }),
  thread("site", 3, { projectId: ProjectId.make("site") }),
  thread("asks", 4, { hasPendingUserInput: true }),
  thread("loose", 1, { projectId: ProjectId.make("gone") }),
  thread("busy", 6),
  thread("settled", 1, { settledOverride: "settled" }),
];

function rows(input: {
  readonly open?: readonly string[];
  readonly selected?: string;
  readonly searchQuery?: string;
  readonly threads?: typeof threads;
  readonly draft?: boolean;
}) {
  const selectedThreadKey = input.selected === undefined ? null : `mac:${input.selected}`;
  const layout = buildThreadListItems({
    threads: input.threads ?? threads,
    environmentId: null,
    searchQuery: input.searchQuery ?? "",
    now: NOW,
    workingShelfEnabled: true,
    workingShelfExpanded: true,
    isWorking: (candidate) => candidate.id === "busy",
    selectedThreadKey,
    groupActive: (activeThreads) =>
      groupActiveThreads({
        activeThreads,
        projects: [
          {
            projectKey: "app",
            displayName: "App",
            memberProjectRefs: [
              { environmentId: mac, projectId: "app" },
              { environmentId: vps, projectId: "app" },
            ],
          },
          {
            projectKey: "site",
            displayName: "Site",
            memberProjectRefs: [{ environmentId: mac, projectId: "site" }],
          },
        ],
        floatStatuses: new Set(["input"]),
        openFoldKeys: new Set(input.open ?? []),
        observedReturnAt: undefined,
        selectedThreadKey,
        now: NOW,
      }),
  });
  const items = buildThreadListRowItems({
    items: layout.items,
    pendingTasks: input.draft ? [{ key: "draft" }] : [],
    workingCount: layout.workingCount,
    workingShelfHeaderIndex: layout.workingShelfHeaderIndex,
    settledCount: layout.settledCount,
    settledShelfHeaderIndex: layout.settledShelfHeaderIndex,
  });
  const headers = layout.projectGroupHeaders;
  return headers == null
    ? items
    : insertProjectGroupHeaders(items, headers.headers, headers.startIndex);
}

const outline = (list: ReturnType<typeof rows>) =>
  list.map((row) =>
    row.type === "list-thread"
      ? `${row.item.variant} ${row.item.thread.id}`
      : row.type === "list-project-group"
        ? `${row.expanded ? "open" : "folded"} ${row.projectKey}`
        : row.type,
  );

it("folds each project under one header between Pinned and the shelves", () => {
  expect(outline(rows({}))).toEqual([
    "card pinned",
    "list-needs-you",
    "card asks",
    "folded app",
    "folded site",
    "folded null",
    "list-working-shelf",
    "card busy",
    "list-settled-shelf",
    "slim settled",
  ]);
});

it("lists an open group's threads from every machine, newest first, as one-line rows", () => {
  expect(outline(rows({ open: ["app"] })).slice(3, 7)).toEqual([
    "open app",
    "folder app-on-vps",
    "folder app-on-mac",
    "folded site",
  ]);
});

it("keeps the open thread listed under its folded header", () => {
  expect(outline(rows({ selected: "site" })).slice(3, 7)).toEqual([
    "folded app",
    "folded site",
    "folder site",
    "folded null",
  ]);
});

it("keeps the headers when every thread is inside a folded group", () => {
  expect(outline(rows({ threads: [thread("only", 1)] }))).toEqual(["list-needs-you", "folded app"]);
});

it("adds no header to a list that holds only a draft", () => {
  expect(outline(rows({ threads: [], draft: true }))).toEqual(["list-pending"]);
});

it("redraws a header when its fold or counts change", () => {
  const header: ThreadListProjectGroupRow = {
    type: "list-project-group",
    key: "list-project-group:app",
    foldKey: "app",
    projectKey: "app",
    expanded: false,
    statusCounts: { woke: 1 },
  };
  expect(projectGroupHeadersEqual({ ...header, statusCounts: { woke: 1 } }, header)).toBe(true);
  expect(projectGroupHeadersEqual({ ...header, expanded: true }, header)).toBe(false);
  expect(projectGroupHeadersEqual({ ...header, statusCounts: { woke: 2 } }, header)).toBe(false);
  expect(projectGroupHeadersEqual({ ...header, statusCounts: { done: 1 } }, header)).toBe(false);
});

it("draws no divider above a header", () => {
  const list = rows({ open: ["app"] });
  const dividers = list.flatMap((row) =>
    row.type === "list-thread" && row.showTrailingDivider ? [row.item.thread.id] : [],
  );
  expect(dividers).toEqual(["app-on-vps"]);
});

it("leaves search results and an empty list ungrouped", () => {
  expect(rows({ searchQuery: "zzz-no-match" })).toEqual([]);
  expect(rows({ threads: [] })).toEqual([]);
  expect(
    outline(rows({ searchQuery: sample!.thread.title })).some((row) => row.startsWith("folded")),
  ).toBe(false);
});
