import { expect, it } from "@effect/vitest";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts/baseSchemas";
import { ProviderInstanceId } from "@t3tools/contracts/providerInstance";
import type { RuntimeMode } from "@t3tools/contracts/providerPolicy";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as McpSchema from "effect/ai/McpSchema";
import * as McpServer from "effect/ai/McpServer";
import * as ComputerUse from "../../../computerUse/ComputerUse.ts";
import * as Driver from "../../../computerUse/Driver.ts";
import type { WorkerRequest, WorkerResponse } from "../../../computerUse/protocol.ts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as DesktopTelemetryReceiver from "../../../resourceTelemetry/DesktopTelemetryReceiver.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { OrchestratorProjectionError } from "../../../orchestration-v2/Orchestrator.ts";
import { liveThreadShell, liveThreadsLayer, threadsLayer } from "../../McpToolAccess.testkit.ts";
import * as ComputerHandlers from "./handlers.ts";
import { ComputerContentToolkit } from "./tools.ts";

const invocation: McpInvocationContext.McpInvocationScope = {
  environmentId: EnvironmentId.make("computer-test"),
  requestNamespace: "claude-test",
  issuedAt: 1,
  capabilities: new Set(["orchestration", "computer"]),
  thread: {
    threadId: ThreadId.make("thread-test"),
    providerSessionId: "claude-test",
    // liveThreadsLayer's shells belong to this instance, so actions see a live caller.
    providerInstanceId: ProviderInstanceId.make("codex"),
  },
  client: undefined,
};
const client = McpSchema.McpServerClient.of({
  clientInfo: { name: "computer-test", version: "1" },
  clientId: 1,
  clientCapabilities: {},
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "computer-test", version: "1" },
  },
  getClient: Effect.die("unused"),
});
const png =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+a9ZkAAAAASUVORK5CYII=";
type Permissions = NonNullable<Extract<WorkerResponse, { ok: true }>["permissions"]>;
const granted: Permissions = { accessibility: true, screenRecording: true, screenLocked: false };
const layerComputerUse = (
  calls: WorkerRequest[],
  failingAction?: number,
  permissions: () => Permissions | undefined = () => granted,
) =>
  ComputerUse.layer.pipe(
    Layer.provide(
      Layer.succeed(Driver.Driver, {
        withSession: (effect) => effect,
        execute: (request) =>
          Effect.sync(() => {
            if (request.kind === "permissions") {
              const current = permissions();
              return current
                ? { ok: true as const, permissions: current }
                : { ok: false as const, code: "failed" as const };
            }
            calls.push(request);
            if (
              request.kind === "action" &&
              calls.filter((call) => call.kind === "action").length === failingAction
            )
              return { ok: false as const, code: "input_requires_foreground" as const };
            if (request.kind === "action" && request.action.kind === "move")
              return { ok: true as const, via: "pointer_event" as const };
            return request.kind !== "snapshot"
              ? { ok: true as const }
              : {
                  ok: true as const,
                  snapshot: {
                    app: "Calculator",
                    pid: 42,
                    truncated: false,
                    elements: ["7", "8", "9", "Multiply"].map((name, index) => ({
                      ref: index + 1,
                      role: "button",
                      name,
                      value: null,
                      enabled: true,
                      editable: false,
                      actions: ["press"],
                      path: [0, index],
                      stableId: `private-id-${index}`,
                      bounds: { x: index * 30, y: 0, width: 30, height: 30 },
                      description: null,
                      states: [],
                      depth: 1,
                    })),
                    offscreen: 0,
                    frontmost: false,
                    ...(request.includeImage
                      ? {
                          image: {
                            data: png,
                            mimeType: "image/png" as const,
                            width: 1,
                            height: 1,
                            window: { id: 7, bounds: { x: 0, y: 0, width: 30, height: 30 } },
                          },
                        }
                      : {}),
                  },
                };
          }),
      }),
    ),
    Layer.provideMerge(
      ServerSettings.layerTest({
        enableAgentComputerAccess: true,
        enableComputerScreenCapture: true,
        computerUseAllowedApps: ["Calculator"],
      }),
    ),
    Layer.provide(
      Layer.mergeAll(NodeServices.layer, NodeCrypto.layer, DesktopTelemetryReceiver.layerTest()),
    ),
  );

const layerTest = (
  calls: WorkerRequest[],
  failingAction?: number,
  threads: typeof liveThreadsLayer = liveThreadsLayer,
  permissions?: () => Permissions | undefined,
) =>
  McpHttpServer.layerComputerTools.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(layerComputerUse(calls, failingAction, permissions)),
    Layer.provideMerge(threads),
  );

it.effect("exposes computer tools with image content and session-bound action receipts", () => {
  const calls: WorkerRequest[] = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    expect(server.tools.map(({ tool }) => tool.name).toSorted()).toEqual([
      "computer_action",
      "computer_open",
      "computer_snapshot",
      "computer_status",
    ]);
    const shot = yield* server.callTool({
      name: "computer_snapshot",
      arguments: { app: "Calculator", includeImage: true },
    });
    expect(shot.isError).toBe(false);
    expect(shot.content.map((item) => item.type)).toEqual(["text", "image"]);
    const text = (shot.content[0] as { text: string }).text;
    // Tree paths and native identifiers stay on the server.
    expect(text).toContain('[1] button "7" {press}');
    expect(text).not.toContain("private-id");
    expect(text).not.toContain(png);
    const snapshotId = /snapshotId=([\w-]+)/.exec(text)![1];
    const args = {
      snapshotId,
      steps: [{ ref: 1, action: "click" }],
    };
    const result = yield* server.callTool({ name: "computer_action", arguments: args });
    expect(result.isError).toBe(false);
    const acted = (result.content[0] as { text: string }).text;
    expect(acted).toMatch(
      /^Completed 1 of 1 steps \(accessibility\)\.\n\nCalculator snapshotId=[\w-]+ \(4 elements; app is in the background\)\nNo changes since the snapshot you acted on\.$/,
    );
    const duplicate = yield* server.callTool({ name: "computer_action", arguments: args });
    expect(duplicate.isError).toBe(true);
    const full = yield* server.callTool({
      name: "computer_action",
      arguments: { ...args, snapshotId: /snapshotId=([\w-]+)/.exec(acted)![1], fullSnapshot: true },
    });
    expect((full.content[0] as { text: string }).text).toContain('[1] button "7" {press}');
    expect(calls.filter((call) => call.kind === "action")).toHaveLength(2);
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
    Effect.provideService(McpSchema.McpServerClient, client),
    Effect.provide(layerTest(calls)),
  );
});

it.effect(
  "denies callers without the computer capability, external callers, malformed input and revoked capture permission before native work",
  () => {
    const calls: WorkerRequest[] = [];
    const withoutCapability: McpInvocationContext.McpInvocationScope = {
      ...invocation,
      capabilities: new Set(["orchestration"]),
    };
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const settings = yield* ServerSettings.ServerSettingsService;
      // Discovery hides computer tools when the session lacks the computer capability.
      const missingCapability = yield* server
        .callTool({ name: "computer_snapshot", arguments: { app: "Calculator" } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, withoutCapability),
          Effect.flip,
        );
      expect(missingCapability.message).toContain("Tool 'computer_snapshot' not found");
      // Behind discovery, the handler maps a missing computer capability to ComputerUseError("disabled").
      const built = yield* ComputerContentToolkit;
      const direct = yield* built
        .handle("computer_snapshot", { app: "Calculator" })
        .pipe(
          Stream.unwrap,
          Stream.run(Sink.last()),
          Effect.flatMap(Effect.fromOption),
          Effect.provideService(McpInvocationContext.McpInvocationContext, withoutCapability),
          Effect.flip,
        );
      expect(direct).toMatchObject({ _tag: "ComputerUseError", code: "disabled" });
      // Computer tools act as their calling thread, so outside clients are not offered them at all.
      const external = yield* server
        .callTool({ name: "computer_snapshot", arguments: { app: "Calculator" } })
        .pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, {
            ...invocation,
            thread: undefined,
          }),
          Effect.flip,
        );
      expect(external.message).toContain("Tool 'computer_snapshot' not found");
      const invalid = yield* server.callTool({ name: "computer_snapshot", arguments: { app: 42 } });
      expect(invalid.isError).toBe(true);
      yield* settings.updateSettings({ enableComputerScreenCapture: false });
      const denied = yield* server.callTool({
        name: "computer_snapshot",
        arguments: { app: "Calculator", includeImage: true },
      });
      expect(denied.isError).toBe(true);
      expect(calls).toHaveLength(0);
    }).pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(ComputerHandlers.layerContent)),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provide(layerTest(calls)),
    );
  },
);

it.effect(
  "reads the thread's live runtime mode on every call, so a lowered mode loses computer use",
  () => {
    const calls: WorkerRequest[] = [];
    // The credential keeps `computer`; only the thread shell changes, as when Codex switches mode in place.
    let mode: RuntimeMode | "unreadable" | "missing" = "full-access";
    const threads = threadsLayer((threadId) =>
      mode === "unreadable"
        ? Effect.fail(new OrchestratorProjectionError({ threadId, cause: new Error("disk I/O") }))
        : mode === "missing"
          ? Effect.succeed(null)
          : Effect.succeed(liveThreadShell(threadId, { runtimeMode: mode })),
    );
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const built = yield* ComputerContentToolkit;
      const snapshot = built
        .handle("computer_snapshot", { app: "Calculator" })
        .pipe(Stream.unwrap, Stream.run(Sink.last()), Effect.flatMap(Effect.fromOption));
      const allowed = yield* server.callTool({
        name: "computer_snapshot",
        arguments: { app: "Calculator" },
      });
      expect(allowed.isError).toBe(false);
      expect(calls).toHaveLength(1);

      mode = "approval-required";
      expect(yield* Effect.flip(snapshot)).toMatchObject({
        _tag: "ComputerUseError",
        code: "requires_full_access",
      });
      const lowered = yield* server.callTool({
        name: "computer_snapshot",
        arguments: { app: "Calculator" },
      });
      expect(lowered.isError).toBe(true);
      expect((lowered.content[0] as { text: string }).text).toContain(
        "only available to threads in full access",
      );

      for (const unread of ["unreadable", "missing"] as const) {
        mode = unread;
        expect(yield* Effect.flip(snapshot)).toMatchObject({
          _tag: "ComputerUseError",
          code: "requires_full_access",
        });
      }
      expect(calls).toHaveLength(1);
    }).pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(ComputerHandlers.layerContent)),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provide(layerTest(calls, undefined, threads)),
    );
  },
);

it.effect(
  "computer_status answers any macOS thread with each reason and fix, while the other tools stay hidden and refused",
  () => {
    const calls: WorkerRequest[] = [];
    let mode: RuntimeMode = "full-access";
    let permissions: Permissions | undefined = granted;
    const threads = threadsLayer((threadId) =>
      Effect.succeed(liveThreadShell(threadId, { runtimeMode: mode })),
    );
    const withoutTools = { ...invocation, capabilities: new Set(["orchestration"] as const) };
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const settings = yield* ServerSettings.ServerSettingsService;
      const status = (scope: McpInvocationContext.McpInvocationScope) =>
        server.callTool({ name: "computer_status", arguments: {} }).pipe(
          Effect.provideService(McpInvocationContext.McpInvocationContext, scope),
          Effect.map(
            (result) =>
              result.structuredContent as {
                readonly available: boolean;
                readonly problems?: ReadonlyArray<string>;
              },
          ),
        );
      const settingOff = "turn on Agent computer access";
      const notFullAccess = "switch the thread to full access";
      const newSession = "session started without the Mac app tools";

      const ready = yield* status(invocation);
      expect(ready).toMatchObject({ available: true, allowedApps: ["Calculator"] });
      expect(ready).not.toHaveProperty("problems");

      const cases = [
        { name: "setting off", enabled: false, scope: invocation, expected: [settingOff] },
        { name: "lowered mode", mode: "auto", scope: invocation, expected: [notFullAccess] },
        { name: "old session", scope: withoutTools, expected: [newSession] },
        {
          name: "no app allowed",
          allowedApps: [],
          permissions: granted,
          scope: invocation,
          expected: ["No app is allowed yet"],
        },
        {
          name: "all three",
          enabled: false,
          mode: "auto",
          scope: withoutTools,
          expected: [settingOff, notFullAccess, newSession],
        },
        {
          name: "no accessibility",
          permissions: { ...granted, accessibility: false },
          scope: invocation,
          expected: ["under Accessibility"],
        },
        {
          name: "locked",
          permissions: { ...granted, screenLocked: true },
          scope: invocation,
          expected: ["screen is locked"],
        },
        { name: "helper down", permissions: null, scope: invocation, expected: ["did not answer"] },
      ] satisfies ReadonlyArray<{
        name: string;
        enabled?: boolean;
        allowedApps?: ReadonlyArray<string>;
        mode?: RuntimeMode;
        permissions?: Permissions | null;
        scope: McpInvocationContext.McpInvocationScope;
        expected: ReadonlyArray<string>;
      }>;
      for (const row of cases) {
        yield* settings.updateSettings({
          enableAgentComputerAccess: row.enabled ?? true,
          computerUseAllowedApps: row.allowedApps ?? ["Calculator"],
        });
        mode = row.mode ?? "full-access";
        permissions = row.permissions === undefined ? granted : (row.permissions ?? undefined);
        const answer = yield* status(row.scope);
        expect(answer.available, row.name).toBe(false);
        expect(answer.problems, row.name).toEqual(
          row.expected.map((text) => expect.stringContaining(text)),
        );
        expect(answer, row.name).toHaveProperty(
          "alwaysBlockedApps",
          expect.stringContaining("Shortcuts"),
        );
        // A thread without access never learns which apps are allowed.
        const denied = row.permissions === undefined;
        expect("allowedApps" in answer, row.name).toBe(!denied);
      }

      yield* settings.updateSettings({ enableAgentComputerAccess: true });
      permissions = { ...granted, screenRecording: false };
      mode = "full-access";
      expect(yield* status(invocation)).toMatchObject({
        available: true,
        problems: [expect.stringContaining("Screen & System Audio Recording")],
      });

      mode = "auto";
      const app = { app: "Calculator" };
      const steps = [{ ref: 1, action: "click" as const }];
      const others = {
        computer_snapshot: app,
        computer_open: app,
        computer_action: { snapshotId: "any", steps },
      };
      const built = yield* ComputerContentToolkit;
      for (const [name, args] of Object.entries(others)) {
        const hidden = yield* server
          .callTool({ name, arguments: args })
          .pipe(
            Effect.provideService(McpInvocationContext.McpInvocationContext, withoutTools),
            Effect.flip,
          );
        expect(hidden.message).toContain(`Tool '${name}' not found`);
        // A credential that kept the capability is still refused by the thread's live mode.
        const refused = yield* built
          .handle(name as "computer_snapshot", args as typeof app)
          .pipe(
            Stream.unwrap,
            Stream.run(Sink.last()),
            Effect.flatMap(Effect.fromOption),
            Effect.flip,
          );
        expect(refused, name).toMatchObject({ code: "requires_full_access" });
      }

      for (const [platform, scope] of [
        ["linux", invocation],
        ["darwin", { ...invocation, thread: undefined }],
      ] as const) {
        const hidden = yield* status(scope).pipe(
          Effect.provideService(HostProcess.Platform, platform),
          Effect.flip,
        );
        expect(hidden.message).toContain("Tool 'computer_status' not found");
      }
      expect(calls).toHaveLength(0);
    }).pipe(
      Effect.provide(McpToolAccess.HandlersLayer.layer(ComputerHandlers.layerContent)),
      Effect.provideService(HostProcess.Platform, "darwin"),
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provide(layerTest(calls, undefined, threads, () => permissions)),
    );
  },
);

it.effect("tells the agent why a step stopped the batch, with the app as it is now", () => {
  const calls: WorkerRequest[] = [];
  return Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const shot = yield* server.callTool({
      name: "computer_snapshot",
      arguments: { app: "Calculator" },
    });
    const snapshotId = /snapshotId=([\w-]+)/.exec((shot.content[0] as { text: string }).text)![1];
    const result = yield* server.callTool({
      name: "computer_action",
      arguments: {
        snapshotId,
        steps: [
          { ref: 1, action: "click" },
          { ref: 2, action: "click", foreground: true },
        ],
      },
    });
    const text = (result.content[0] as { text: string }).text;
    expect(text).not.toContain("Failed to encode");
    expect(text).toMatch(
      /^Completed 1 of 2 steps \(accessibility\)\.\nStep 2 stopped the batch: .+/,
    );
    expect(text).toContain("Calculator snapshotId=");
    expect(result.isError).toBe(false);
  }).pipe(
    Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
    Effect.provideService(McpSchema.McpServerClient, client),
    Effect.provide(layerTest(calls, 2)),
  );
});

it.effect(
  "says when a hover posted in the background changed nothing, and what to do instead",
  () => {
    const calls: WorkerRequest[] = [];
    return Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const act = (snapshotText: string, steps: ReadonlyArray<Record<string, unknown>>) =>
        server
          .callTool({
            name: "computer_action",
            arguments: { snapshotId: /snapshotId=([\w-]+)/.exec(snapshotText)![1], steps },
          })
          .pipe(Effect.map((result) => (result.content[0] as { text: string }).text));
      const shot = yield* server.callTool({
        name: "computer_snapshot",
        arguments: { app: "Calculator" },
      });
      const hovered = yield* act((shot.content[0] as { text: string }).text, [
        { ref: 1, action: "hover" },
      ]);
      expect(hovered).toContain("No changes since the snapshot you acted on.");
      expect(hovered).toContain("only under the user's real pointer");
      // A click delivered through accessibility is not a hover, so it gets no note.
      const clicked = yield* act(hovered, [{ ref: 1, action: "click" }]);
      expect(clicked).toContain("Completed 1 of 1 steps (accessibility)");
      expect(clicked).not.toContain("real pointer");
    }).pipe(
      Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
      Effect.provideService(McpSchema.McpServerClient, client),
      Effect.provide(layerTest(calls)),
    );
  },
);
