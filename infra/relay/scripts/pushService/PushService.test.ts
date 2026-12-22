// oxlint-disable-next-line effecttsgo/node-builtin-import -- Effect's Crypto has no generateKeyPairSync.
import * as NodeCrypto from "node:crypto";

import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  NodeId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts/baseSchemas";
import type {
  OrchestrationV2Command,
  OrchestrationV2TurnItem,
} from "@t3tools/contracts/orchestrationV2";
import type {
  RelayAgentActivityState,
  RelayDeviceRegistrationRequest,
} from "@t3tools/contracts/relay";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";
import * as TestClock from "effect/testing/TestClock";

import * as ApnsClient from "../../src/agentActivity/ApnsClient.ts";
import * as ApnsProviderTokens from "../../src/agentActivity/ApnsProviderTokens.ts";
import { PUBLISH_CONFIRM_MS } from "./AgentActivityLedger.ts";
import type { EnvironmentConnection } from "./EnvironmentConnection.ts";
import type { NotificationThread } from "./notificationContent.ts";
import * as PushService from "./PushService.ts";
import type { NeedsYouThread, ThreadAgentActivity } from "./threadAgentActivity.ts";

const { privateKey } = NodeCrypto.generateKeyPairSync("ec", {
  namedCurve: "P-256",
  privateKeyEncoding: { type: "pkcs8", format: "pem" },
  publicKeyEncoding: { type: "spki", format: "pem" },
});

const BUNDLE_ID = "com.baptistearno.t3code";
const homeServer = EnvironmentId.make("env-home");
const macbook = EnvironmentId.make("env-mac");

interface SentRequest {
  readonly url: string;
  readonly topic: string | undefined;
  readonly pushType: string | undefined;
  readonly payload: {
    readonly aps: {
      readonly alert?: { readonly title: string };
      readonly category?: string;
      readonly event?: string;
      readonly "content-state"?: { readonly props: string };
    };
    readonly t3?: { readonly actionId?: string };
  };
}

const state = (
  environmentId: EnvironmentId,
  title: string,
  phase: RelayAgentActivityState["phase"],
): RelayAgentActivityState => ({
  environmentId,
  threadId: ThreadId.make(title),
  projectTitle: "t3code",
  threadTitle: title,
  phase,
  headline: phase,
  modelTitle: "Opus",
  updatedAt: DateTime.formatIso(DateTime.makeUnsafe(0)),
  deepLink: `/threads/${environmentId}/${title}`,
});

const activityOf = (
  states: ReadonlyArray<RelayAgentActivityState>,
  completedThread: (state: RelayAgentActivityState) => NeedsYouThread | null = () => null,
  pinned: ReadonlyArray<ThreadId> = [],
) =>
  new Map<ThreadId, ThreadAgentActivity>(
    states.map((value) => [
      value.threadId,
      {
        source: {
          projectTitle: value.projectTitle,
          workspaceRoot: "/repo",
          latestRunId: null,
          lastError: null,
          request: null,
        },
        state: value,
        pinned: pinned.includes(value.threadId),
        subagentRequestId: null,
        unsettledCompletion: null,
        completedThread: completedThread(value),
      },
    ]),
  );

/** A completed run that answered `minutes` after the user's message. */
const answeredAfter =
  (minutes: Record<string, number>) =>
  (value: RelayAgentActivityState): NeedsYouThread | null => {
    const after = minutes[value.threadTitle];
    if (value.phase !== "completed" || after === undefined) return null;
    return {
      id: value.threadId,
      environmentId: value.environmentId,
      createdAt: "2026-11-20T10:00:00.000Z",
      unsettledAt: null,
      latestRun: {
        runId: RunId.make(`run-${value.threadTitle}`),
        status: "completed",
        requestedAt: "2026-11-20T10:00:00.000Z",
        startedAt: "2026-11-20T10:00:00.000Z",
        completedAt: DateTime.formatIso(
          DateTime.makeUnsafe(Date.parse("2026-11-20T10:00:00.000Z") + after * 60_000),
        ),
        assistantMessageId: null,
      },
      latestUserAuthoredMessageAt: "2026-11-20T10:00:00.000Z",
      hasPendingApprovals: false,
      hasPendingUserInput: false,
      interactionMode: "default",
      hasActionableProposedPlan: false,
    };
  };

const device = (pushToken: string): RelayDeviceRegistrationRequest => ({
  deviceId: "iphone",
  label: "iPhone",
  platform: "ios",
  iosMajorVersion: 26,
  bundleId: BUNDLE_ID,
  apsEnvironment: "production",
  pushToken,
  preferences: {
    liveActivitiesEnabled: true,
    notificationsEnabled: true,
    notifyOnApproval: true,
    notifyOnInput: true,
    notifyOnCompletion: true,
    notifyOnFailure: true,
  },
});

/** Runs against a push service whose APNs answers every request with `status`. */
const withPushService = <A, E>(
  status: number,
  body: (
    requests: Array<SentRequest>,
    stateFile: string,
  ) => Effect.Effect<A, E, PushService.PushService | FileSystem.FileSystem | Scope.Scope>,
) =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const stateFile = `${yield* fs.makeTempDirectoryScoped()}/state.json`;
    const requests: Array<SentRequest> = [];
    const apnsHttp = HttpClient.make((request) =>
      Effect.sync(() => {
        const bytes = request.body._tag === "Uint8Array" ? request.body.body : new Uint8Array();
        requests.push({
          url: request.url,
          topic: request.headers["apns-topic"],
          pushType: request.headers["apns-push-type"],
          payload: JSON.parse(new TextDecoder().decode(bytes)),
        });
        const reason = status === 410 ? JSON.stringify({ reason: "Unregistered" }) : "";
        return HttpClientResponse.fromWeb(request, new Response(reason, { status }));
      }),
    );
    const layer = PushService.layer.pipe(
      Layer.provide(
        Layer.succeed(PushService.PushServiceSettings, {
          stateFile,
          environmentCount: 2,
          apns: {
            teamId: "YJ5SMWX927",
            keyId: "KEY1234567",
            privateKey: Redacted.make(privateKey),
            bundleId: BUNDLE_ID,
          },
        }),
      ),
      Layer.provide(ApnsClient.layer),
      Layer.provide([
        ApnsProviderTokens.layer,
        NodeCryptoLayer.layer,
        Layer.succeed(HttpClient.HttpClient, apnsHttp),
      ]),
    );
    return yield* body(requests, stateFile).pipe(Effect.provide(layer));
  }).pipe(Effect.scoped, Effect.provide(NodeServices.layer));

describe("PushService", () => {
  it.effect.each([200, 500])(
    "only suppresses a duplicate completion after a successful agent alert (APNs %i)",
    (status) =>
      withPushService(status, (requests) =>
        Effect.gen(function* () {
          const push = yield* PushService.PushService;
          const phone = device("push-token");
          yield* push.registerDevice(phone);
          const alert = {
            id: "deploy",
            runId: RunId.make("run-deploy/preview"),
            threadId: ThreadId.make("deploy/preview"),
            title: "Preview ready",
            message: "Open the thread to review.",
          };
          yield* push.reportPresence({ clientId: "mac", active: true });
          yield* push.notify(homeServer, { ...alert, id: "desktop" });
          yield* push.reportPresence({ clientId: "mac", active: false });
          yield* push.notify(homeServer, alert);
          yield* push.notify(homeServer, alert);
          expect((yield* push.snapshot).aggregate).toBeNull();

          expect(requests).toHaveLength(1);
          expect(requests[0]?.payload.aps).not.toHaveProperty("interruption-level");
          const running = state(homeServer, alert.threadId, "running");
          yield* push.ingest({
            source: "home server",
            environmentId: homeServer,
            activity: activityOf([running]),
            replace: true,
          });
          yield* push.ingest({
            source: "home server",
            environmentId: homeServer,
            activity: activityOf(
              [{ ...running, phase: "completed" }],
              answeredAfter({ [alert.threadId]: 1 }),
            ),
            replace: false,
          });
          yield* TestClock.adjust(PUBLISH_CONFIRM_MS);
          expect(requests).toHaveLength(status === 200 ? 1 : 2);
          yield* push.registerDevice({
            ...phone,
            preferences: { ...phone.preferences, notifyOnCompletion: false },
          });
          yield* push.notify(homeServer, { ...alert, id: "only-when-needed" });
          expect(requests).toHaveLength(status === 200 ? 1 : 2);
          expect(requests[0]).toMatchObject({
            pushType: "alert",
            payload: {
              aps: { alert: { title: alert.title, body: alert.message } },
              body: {
                environmentId: homeServer,
                threadId: alert.threadId,
                deepLink: "/threads/env-home/deploy%2Fpreview",
              },
            },
          });

          yield* push.registerDevice(phone);
          yield* push.reportPresence({ clientId: "mac", active: true });
          yield* push.notify(homeServer, { ...alert, id: "approve-payment", timeSensitive: true });
          expect(requests.at(-1)?.payload.aps).toMatchObject({
            alert: { title: alert.title, body: alert.message },
            "interruption-level": "time-sensitive",
          });
        }),
      ),
  );

  it.effect("alerts only for agent messages even when a thread needs approval", () =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        const phone = device("push-token");
        yield* push.registerDevice({
          ...phone,
          preferences: {
            ...phone.preferences,
            notifyOnApproval: false,
            notifyOnInput: false,
            notifyOnCompletion: false,
            notifyOnFailure: false,
            notifyOnAgentMessage: true,
          },
        });
        const running = state(homeServer, "Checkout", "running");
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([running]),
          replace: true,
        });
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([{ ...running, phase: "waiting_for_approval" }]),
          replace: false,
        });
        yield* push.notify(homeServer, {
          id: "agent-message",
          runId: null,
          threadId: running.threadId,
          title: "Preview ready",
          message: "Ready to review.",
        });
        expect(requests.map((request) => request.payload.aps.alert?.title)).toEqual([
          "Preview ready",
        ]);
      }),
    ),
  );

  it.effect("alerts for questions and pinned threads on both push and Live Activities", () =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        for (const id of ["phone", "tablet"]) {
          const base = device(id);
          yield* push.registerDevice({
            ...base,
            deviceId: id,
            preferences: {
              ...base.preferences,
              notifyOnAgentMessage: true,
              notifyOnPinned: true,
              notifyOnApproval: false,
              notifyOnCompletion: false,
              notifyOnFailure: false,
            },
          });
        }
        const watch = state(homeServer, "Watch", "running");
        const other = state(homeServer, "Other", "running");
        const send = (states: ReadonlyArray<RelayAgentActivityState>, replace = false) =>
          push.ingest({
            source: "home server",
            environmentId: homeServer,
            activity: activityOf(states, undefined, [watch.threadId]),
            replace,
          });
        yield* send([watch, other], true);
        yield* push.ingest({
          source: "macbook",
          environmentId: macbook,
          activity: activityOf([]),
          replace: true,
        });
        yield* push.registerLiveActivity({ deviceId: "tablet", activityPushToken: "card" });
        yield* send([{ ...other, phase: "waiting_for_approval" }]);
        yield* send([{ ...other, phase: "waiting_for_input" }]);
        yield* send([{ ...other, phase: "failed" }]);
        yield* send([{ ...watch, phase: "waiting_for_approval" }]);
        yield* send([{ ...watch, phase: "failed" }]);
        const busy = Array.from({ length: 5 }, (_, i) => state(homeServer, String(i), "running"));
        yield* send([watch, other, ...busy]);
        yield* send([
          { ...other, phase: "completed" },
          { ...watch, phase: "completed" },
        ]);
        yield* TestClock.adjust(PUBLISH_CONFIRM_MS);
        // Wait for the confirmation to release the service lock after delivering both publications.
        yield* send([]);
        expect(
          requests.flatMap(({ url, payload }) =>
            payload.aps.alert ? [[url.split("/").at(-1), payload.aps.alert.title]] : [],
          ),
        ).toEqual([
          ["phone", "Other"],
          ["card", "Other"],
          ["phone", "Watch"],
          ["card", "Watch"],
          ["phone", "Watch"],
          ["card", "Watch"],
          ["phone", "Watch"],
          ["tablet", "Watch"],
        ]);
      }),
    ),
  );

  it.effect("notifies a device without a Live Activity under its own bundle", () =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        yield* push.registerDevice(device("push-token"));
        const running = state(homeServer, "Fix the build", "running");
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([running]),
          replace: true,
        });
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([{ ...running, phase: "waiting_for_approval" }]),
          replace: false,
        });
        expect(requests).toEqual([
          expect.objectContaining({
            url: "https://api.push.apple.com/3/device/push-token",
            topic: BUNDLE_ID,
            pushType: "alert",
            payload: expect.objectContaining({
              aps: expect.objectContaining({
                alert: { title: "Fix the build", subtitle: "t3code", body: "Approval" },
              }),
            }),
          }),
        ]);
      }),
    ),
  );

  it.effect("keeps one Live Activity across environments and alerts a confirmed completion", () =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        yield* push.registerDevice(device("push-token"));
        const onHome = state(homeServer, "Home task", "running");
        const onMac = state(macbook, "Mac task", "running");
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([onHome]),
          replace: true,
        });
        yield* push.ingest({
          source: "macbook",
          environmentId: macbook,
          activity: activityOf([onMac]),
          replace: true,
        });
        yield* push.registerLiveActivity({
          deviceId: "iphone",
          activityPushToken: "activity-token",
        });
        const replay = requests.at(-1);
        expect(replay?.topic).toBe(`${BUNDLE_ID}.push-type.liveactivity`);
        expect(replay?.payload.aps.alert).toBeUndefined();
        expect(JSON.parse(replay?.payload.aps["content-state"]?.props ?? "{}")).toMatchObject({
          activeCount: 2,
        });

        yield* push.ingest({
          source: "macbook",
          environmentId: macbook,
          activity: activityOf([{ ...onMac, phase: "completed" }]),
          replace: false,
        });
        const beforeConfirmation = requests.length;
        yield* TestClock.adjust(PUBLISH_CONFIRM_MS);
        expect(requests.slice(beforeConfirmation)).toEqual([
          expect.objectContaining({
            pushType: "liveactivity",
            payload: expect.objectContaining({
              aps: expect.objectContaining({
                event: "update",
                alert: expect.objectContaining({ title: "Mac task", body: "Done: t3code" }),
              }),
            }),
          }),
        ]);
      }),
    ),
  );

  it.effect("moves an APNs token to the new device ID and keeps it when a refresh omits it", () =>
    withPushService(200, (requests, stateFile) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        const { bundleId: _default, ...previous } = device("push-token");
        yield* push.registerDevice({ ...previous, deviceId: "previous" });
        yield* push.registerDevice(device("push-token"));
        const { pushToken: _omitted, ...withoutToken } = device("unused");
        yield* push.registerDevice(withoutToken);
        const running = state(homeServer, "Fix the build", "running");
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([running]),
          replace: true,
        });
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([{ ...running, phase: "waiting_for_input" }]),
          replace: false,
        });
        expect(requests.map((request) => request.url)).toEqual([
          "https://api.push.apple.com/3/device/push-token",
        ]);
        const saved = yield* (yield* FileSystem.FileSystem).readFileString(stateFile);
        expect(JSON.parse(saved)).toMatchObject({
          devices: [{ deviceId: "iphone", pushToken: "push-token" }],
        });
      }),
    ),
  );

  it.effect("ends no card on an empty aggregate until every environment has reported", () =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        yield* push.registerLiveActivity({
          deviceId: "iphone",
          activityPushToken: "activity-token",
        });
        yield* TestClock.adjust("16 minutes");
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([]),
          replace: true,
        });
        yield* push.endIdleLiveActivities;
        expect(requests).toEqual([]);
        const onMac = state(macbook, "Mac task", "running");
        yield* push.ingest({
          source: "macbook",
          environmentId: macbook,
          activity: activityOf([onMac]),
          replace: true,
        });
        expect(requests).toEqual([
          expect.objectContaining({
            url: "https://api.push.apple.com/3/device/activity-token",
            payload: expect.objectContaining({
              aps: expect.objectContaining({ event: "update" }),
            }),
          }),
        ]);
      }),
    ),
  );

  it.effect("ends the card once two entries for one environment have both reported", () =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        yield* push.registerLiveActivity({
          deviceId: "iphone",
          activityPushToken: "activity-token",
        });
        yield* TestClock.adjust("16 minutes");
        const empty = { environmentId: homeServer, activity: activityOf([]), replace: true };
        yield* push.ingest({ source: "home server", ...empty });
        yield* push.ingest({ source: "home server over Tailscale", ...empty });
        yield* push.endIdleLiveActivities;
        expect(requests.map((request) => request.payload.aps.event)).toContain("end");
      }),
    ),
  );

  it.effect("updates the card without an alert when notifications are off", () =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        const quiet = device("push-token");
        yield* push.registerDevice({
          ...quiet,
          preferences: { ...quiet.preferences, notificationsEnabled: false },
        });
        const running = state(homeServer, "Fix the build", "running");
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([running]),
          replace: true,
        });
        yield* push.ingest({
          source: "macbook",
          environmentId: macbook,
          activity: activityOf([]),
          replace: true,
        });
        yield* push.registerLiveActivity({
          deviceId: "iphone",
          activityPushToken: "activity-token",
        });
        const sentBefore = requests.length;
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([{ ...running, phase: "waiting_for_approval" }]),
          replace: false,
        });
        expect(requests.slice(sentBefore)).toEqual([
          expect.objectContaining({
            payload: expect.objectContaining({
              aps: expect.not.objectContaining({ alert: expect.anything() }),
            }),
          }),
        ]);
        expect(requests.at(-1)?.payload.aps.event).toBe("update");
        expect(requests.every((request) => request.pushType === "liveactivity")).toBe(true);
      }),
    ),
  );

  it.effect("alerts a device that wants only threads needing it for quick replies alone", () =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        const needsYou = (deviceId: string, pushToken: string) => {
          const base = device(pushToken);
          return push.registerDevice({
            ...base,
            deviceId,
            preferences: {
              ...base.preferences,
              notifyOnCompletion: false,
              notifyOnFailure: false,
              needsYouQuickReplyMinutes: 5,
            },
          });
        };
        yield* needsYou("iphone", "iphone-token");
        yield* needsYou("ipad", "ipad-token");
        const quick = state(homeServer, "Quick", "running");
        const slow = state(homeServer, "Slow", "running");
        const replies = answeredAfter({ Quick: 1, Slow: 20 });
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([quick, slow]),
          replace: true,
        });
        yield* push.ingest({
          source: "macbook",
          environmentId: macbook,
          activity: activityOf([]),
          replace: true,
        });
        yield* push.registerLiveActivity({ deviceId: "ipad", activityPushToken: "ipad-activity" });
        const sentBefore = requests.length;
        for (const finished of [slow, quick]) {
          yield* push.ingest({
            source: "home server",
            environmentId: homeServer,
            activity: activityOf([{ ...finished, phase: "completed" }], replies),
            replace: false,
          });
          yield* TestClock.adjust(PUBLISH_CONFIRM_MS);
        }
        const alerts = requests
          .slice(sentBefore)
          .filter((request) => request.payload.aps.alert !== undefined)
          .map((request) => [request.url.split("/").at(-1), request.payload.aps.alert?.title]);
        expect(alerts).toEqual([
          ["iphone-token", "Quick"],
          ["ipad-activity", "Quick"],
        ]);
      }),
    ),
  );

  it.effect("rings nothing while a desktop app is in use, and again once it stops reporting", () =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        yield* push.registerDevice(device("push-token"));
        const running = state(homeServer, "Fix the build", "running");
        const ingest = (phase: RelayAgentActivityState["phase"]) =>
          push.ingest({
            source: "home server",
            environmentId: homeServer,
            activity: activityOf([{ ...running, phase }]),
            replace: false,
          });
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([running]),
          replace: true,
        });
        yield* push.reportPresence({ clientId: "macbook", active: true });
        yield* ingest("waiting_for_approval");
        yield* ingest("running");
        expect(requests).toEqual([]);

        yield* TestClock.adjust(PushService.PRESENCE_TTL_MS);
        yield* ingest("waiting_for_input");
        expect(requests.map((request) => request.payload.aps.alert?.title)).toEqual([
          "Fix the build",
        ]);
      }),
    ),
  );

  it.effect("forgets a token APNs no longer accepts", () =>
    withPushService(410, (requests, stateFile) =>
      Effect.gen(function* () {
        const push = yield* PushService.PushService;
        yield* push.registerDevice(device("stale-token"));
        const running = state(homeServer, "Fix the build", "running");
        yield* push.ingest({
          source: "home server",
          environmentId: homeServer,
          activity: activityOf([running]),
          replace: true,
        });
        const waiting = (phase: RelayAgentActivityState["phase"]) =>
          push.ingest({
            source: "home server",
            environmentId: homeServer,
            activity: activityOf([{ ...running, phase }]),
            replace: false,
          });
        yield* waiting("waiting_for_approval");
        yield* waiting("running");
        yield* waiting("waiting_for_input");
        expect(requests).toHaveLength(1);
        const saved = yield* (yield* FileSystem.FileSystem).readFileString(stateFile);
        expect(JSON.parse(saved).devices[0].pushToken).toBeNull();
      }),
    ),
  );

  const requestId = RuntimeRequestId.make("request-1");
  const waitingThread = (
    kind: "user_input" | "command",
    item: Partial<OrchestrationV2TurnItem>,
  ): NotificationThread => ({
    runtimeRequests: [
      {
        id: requestId,
        nodeId: NodeId.make("node"),
        providerTurnId: null,
        nativeRequestRef: null,
        kind,
        status: "pending",
        responseCapability: { type: "live", providerSessionId: "session" as never },
        createdAt: DateTime.makeUnsafe(0),
        resolvedAt: null,
      },
    ],
    turnItems: [{ id: TurnItemId.make("item"), requestId, ...item } as OrchestrationV2TurnItem],
  });
  const webhook = waitingThread("user_input", {
    type: "user_input_request",
    questions: [
      {
        id: "webhook",
        header: "Webhook",
        question: "Keep the **old webhook**?",
        options: [
          { label: "Yes", description: "Keep it", value: "keep" },
          { label: "No", description: "Drop it" },
        ],
        allowCustomAnswer: false,
      },
    ],
  });
  const command = (
    prompt: string,
    { input = prompt, toolUse = "tool", driver = "claudeAgent" },
  ): NotificationThread => {
    const ref = (nativeId: string) => ({ driver, nativeId, strength: "strong" });
    const waiting = waitingThread("command", {
      type: "approval_request",
      requestKind: "command",
      prompt,
      nativeItemRef: ref("tool") as never,
    });
    const run = {
      type: "command_execution",
      input,
      nativeItemRef: ref(toolUse) as never,
    } as Partial<OrchestrationV2TurnItem> as OrchestrationV2TurnItem;
    return { ...waiting, turnItems: [run, ...waiting.turnItems] };
  };

  /** Waits in `thread` and returns the notification it sent and the commands its buttons dispatch. */
  const notifyWait = Effect.fnUntraced(function* (
    requests: Array<SentRequest>,
    phase: "waiting_for_input" | "waiting_for_approval",
    thread: NotificationThread,
    allowActions = true,
    readThread: EnvironmentConnection["readThread"] = () => Effect.succeed(thread),
  ) {
    const push = yield* PushService.PushService;
    const commands: Array<OrchestrationV2Command> = [];
    yield* push.connect(homeServer, {
      allowActions,
      readThread,
      readAsset: () => Effect.succeed(new Uint8Array()),
      dispatch: (sent) => Effect.sync(() => void commands.push(sent)),
    });
    yield* push.registerDevice(device("push-token"));
    const running = state(homeServer, "Stripe", "running");
    const ingest = (value: RelayAgentActivityState, replace: boolean) =>
      push.ingest({
        source: "home server",
        environmentId: homeServer,
        activity: new Map(
          [...activityOf([value])].map(([id, activity]) => [
            id,
            {
              ...activity,
              source: { ...activity.source, request: { threadId: value.threadId, requestId } },
            },
          ]),
        ),
        replace,
      });
    yield* ingest(running, true);
    yield* ingest({ ...running, phase }, false);
    return { push, commands, payload: requests.at(-1)!.payload };
  });

  it.effect("answers a question from its notification and saves that for a restart", () =>
    withPushService(200, (requests, stateFile) =>
      Effect.gen(function* () {
        const { push, commands, payload } = yield* notifyWait(
          requests,
          "waiting_for_input",
          webhook,
        );
        expect(payload).toMatchObject({
          aps: {
            alert: {
              title: "Stripe",
              subtitle: "t3code",
              body: "Keep the **old webhook**?\n• Yes: Keep it\n• No: Drop it",
            },
            category: "t3.choice",
          },
          t3: { choices: ["Yes", "No"], allowsReply: false },
        });
        const actionId = payload.t3!.actionId!;
        yield* push.act({ actionId, action: { type: "choose", option: 0 } });
        yield* push.act({ actionId, action: { type: "choose", option: 0 } });
        expect(commands[0]).toMatchObject({
          type: "runtime-request.respond",
          threadId: "Stripe",
          requestId,
          answers: { webhook: "keep" },
        });
        // A phone that lost the reply sends the same command, which the environment replays.
        expect(commands[1]!.commandId).toBe(commands[0]!.commandId);

        // Only what the notification offered, for as long as it may be used.
        for (const action of [
          { type: "choose", option: 2 },
          { type: "reply", text: "Something else" },
          { type: "approve" },
          { type: "snooze" },
        ] as const) {
          expect(yield* Effect.flip(push.act({ actionId, action }))).toMatchObject({
            reason: "refused",
          });
        }
        const unknown = push.act({ actionId: "guess", action: { type: "snooze" } });
        expect(yield* Effect.flip(unknown)).toMatchObject({ reason: "expired" });
        expect(commands).toHaveLength(2);

        const fs = yield* FileSystem.FileSystem;
        expect(yield* fs.readFileString(stateFile)).toContain(actionId);
        yield* TestClock.adjust("8 days");
        const late = push.act({ actionId, action: { type: "choose", option: 0 } });
        expect(yield* Effect.flip(late)).toMatchObject({ reason: "expired" });
      }),
    ),
  );

  it.effect.each([
    { name: "a short command", prompt: "rm -rf dist", allowActions: true, offered: true },
    {
      name: "a tool that only sends a summary",
      prompt: "Claude wants to fetch a page",
      input: "ls",
      allowActions: true,
      offered: false,
    },
    {
      name: "a tool whose text matches an earlier command",
      prompt: "systemctl restart app",
      toolUse: "earlier",
      allowActions: true,
      offered: false,
    },
    {
      name: "an agent that may name only part of the command",
      prompt: "npm test",
      driver: "cursor",
      allowActions: true,
      offered: false,
    },
    {
      name: "a command followed by its folder",
      prompt: "rm -rf dist\ncwd /repo",
      input: "rm -rf dist",
      allowActions: true,
      offered: true,
    },
    { name: "a read-only token", prompt: "rm -rf dist", allowActions: false, offered: false },
    {
      name: "a command too long to read whole",
      prompt: `echo ${"a".repeat(400)}; rm -rf ~`,
      allowActions: true,
      offered: false,
    },
    {
      name: "a command pushed out of view",
      prompt: `ls${"\n".repeat(20)}rm -rf ~`,
      allowActions: true,
      offered: false,
    },
    {
      name: "a command with undrawn characters",
      prompt: "echo \u202Efr- mr",
      allowActions: true,
      offered: false,
    },
  ])("offers approval from a notification for $name: $offered", (row) =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const { payload } = yield* notifyWait(
          requests,
          "waiting_for_approval",
          command(row.prompt, row),
          row.allowActions,
        );
        expect(payload.aps.category).toBe(row.offered ? "t3.approval" : undefined);
        expect(payload.t3?.actionId !== undefined).toBe(row.offered);
      }),
    ),
  );

  it.effect("still alerts when its environment answers nonsense or not at all", () =>
    withPushService(200, (requests) =>
      Effect.gen(function* () {
        const broken = yield* notifyWait(requests, "waiting_for_input", webhook, true, () =>
          Effect.die("undecodable"),
        );
        expect(broken.payload.aps.alert).toMatchObject({ title: "Stripe", body: "Input" });
        const silent = yield* notifyWait(
          requests,
          "waiting_for_input",
          webhook,
          true,
          () => Effect.never,
        ).pipe(Effect.forkScoped);
        yield* TestClock.adjust("3 seconds");
        expect((yield* Fiber.join(silent)).payload.aps).not.toHaveProperty("category");
        expect(requests).toHaveLength(2);
      }),
    ),
  );
});
