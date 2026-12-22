import { CommandId, EnvironmentId, MessageId, ThreadId } from "@t3tools/contracts/baseSchemas";
import type { AgentNotification, OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import type { AssetResource } from "@t3tools/contracts/assets";
import type {
  NotificationActionRequest,
  PushServicePresenceReport,
} from "@t3tools/contracts/pushService";
import type {
  RelayAgentActivityAggregateState,
  RelayAgentActivityState,
  RelayAgentActivitySnapshotResponse,
  RelayApnsEnvironment,
  RelayDeviceRegistrationRequest,
  RelayLiveActivityRegistrationRequest,
} from "@t3tools/contracts/relay";
import {
  buildAgentAwarenessDeepLink,
  RecentAgentNotifications,
} from "@t3tools/shared/agentAwareness";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Digest from "effect/crypto/Digest";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import {
  makeAggregateState,
  statusForPhase,
  TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS,
} from "../../src/agentActivity/agentActivityAggregate.ts";
import { isTerminalPhase } from "../../src/agentActivity/agentActivityPayloads.ts";
import * as ApnsClient from "../../src/agentActivity/ApnsClient.ts";
import { AgentActivityLedger, type Publication } from "./AgentActivityLedger.ts";
import {
  applyDeliveryOutcome,
  chooseDeliveries,
  PushDevice,
  type ChosenDelivery,
  type DeliveryOutcome,
} from "./deliveries.ts";
import type { EnvironmentConnection } from "./EnvironmentConnection.ts";
import {
  agentAlertContent,
  notificationContent,
  NotificationTarget,
  type NotificationContent,
} from "./notificationContent.ts";
import { richNotificationPayload } from "./notificationPayload.ts";
import type { ThreadAgentActivity } from "./threadAgentActivity.ts";

// A desktop app reports every 30 s while active, so one lost report does not let alerts ring.
export const PRESENCE_TTL_MS = 90_000;

const PERMANENT_APNS_TOKEN_REASONS = new Set([
  "BadDeviceToken",
  "DeviceTokenNotForTopic",
  "Unregistered",
]);

// The notification goes out with its short text when the environment is slower than this.
const CONTENT_TIMEOUT = "3 seconds";
// Alerts leave one at a time, so an environment that timed out is not waited for again at once.
const CONTENT_RETRY_MS = 60_000;
const IMAGE_TIMEOUT = "15 seconds";
// Under the app's own limit, which has to fit in the background time iOS grants.
const ACTION_TIMEOUT = "8 seconds";
const ACTION_TTL_MS = 7 * 24 * 60 * 60_000;
const SNOOZE_MS = 60 * 60_000;
const MAX_ACTIONS = 300;
const MAX_IMAGES = 300;

/** What the buttons of one sent notification may act on. */
const SentAction = Schema.Struct({
  id: Schema.String,
  environmentId: EnvironmentId,
  threadId: ThreadId,
  target: NotificationTarget,
  expiresAt: Schema.Number,
});
type SentAction = typeof SentAction.Type;

const PushState = Schema.Struct({
  devices: Schema.Array(PushDevice),
  actions: Schema.optionalKey(Schema.Array(SentAction)),
});
const decodePushState = Schema.decodeUnknownEffect(Schema.fromJsonString(PushState));
const encodePushState = Schema.encodeEffect(Schema.fromJsonString(PushState));

const DEFAULT_PREFERENCES = {
  liveActivitiesEnabled: true,
  notificationsEnabled: true,
  notifyOnApproval: true,
  notifyOnInput: true,
  notifyOnCompletion: true,
  notifyOnFailure: true,
};

function outcomeOf(result: ApnsClient.ApnsDeliveryResult): DeliveryOutcome {
  if (result.ok) return "delivered";
  const permanent =
    result.status === 410 ||
    (result.status === 400 &&
      result.reason !== undefined &&
      PERMANENT_APNS_TOKEN_REASONS.has(result.reason));
  return permanent ? "token-invalid" : "failed";
}

export class NotificationActionError extends Schema.TaggedError<NotificationActionError>()(
  "NotificationActionError",
  { reason: Schema.Literals(["expired", "refused", "unreachable"]) },
) {
  override get message(): string {
    return `The notification action failed: ${this.reason}.`;
  }
}

const actionKey = (request: NotificationActionRequest) =>
  new TextEncoder().encode(JSON.stringify([request.actionId, request.action]));

/** The command an action stands for, or null when its notification never offered it. */
function commandFor(
  sent: SentAction,
  action: NotificationActionRequest["action"],
  commandId: CommandId,
  nowMs: number,
): OrchestrationV2Command | null {
  const { target, threadId } = sent;
  switch (target.type) {
    case "thread":
      if (action.type === "snooze") {
        return {
          type: "thread.snooze",
          commandId,
          threadId,
          snoozedUntil: DateTime.formatIso(DateTime.makeUnsafe(nowMs + SNOOZE_MS)),
        };
      }
      if (action.type !== "reply") return null;
      return {
        type: "message.dispatch",
        commandId,
        createdBy: "user",
        creationSource: "mobile",
        threadId,
        messageId: MessageId.make(commandId),
        text: action.text,
        attachments: [],
        deliveryIntent: "auto",
        dispatchMode: { type: "start_immediately" },
      };
    case "question": {
      const answer =
        action.type === "choose"
          ? target.choices[action.option]
          : action.type === "reply" && target.allowsReply
            ? action.text
            : undefined;
      if (answer === undefined) return null;
      return {
        type: "runtime-request.respond",
        commandId,
        threadId: target.threadId,
        requestId: target.requestId,
        answers: { [target.questionId]: answer },
        creationSource: "mobile",
      };
    }
    case "approval":
      if (action.type !== "approve" && action.type !== "decline") return null;
      return {
        type: "runtime-request.respond",
        commandId,
        threadId: target.threadId,
        requestId: target.requestId,
        decision: action.type === "approve" ? "accept" : "decline",
        creationSource: "mobile",
      };
  }
}

export class PushServiceSettings extends Context.Service<
  PushServiceSettings,
  {
    readonly stateFile: string;
    /** No card ends on an empty aggregate before every configured source has reported since start. */
    readonly environmentCount: number;
    readonly apns: {
      readonly teamId: string;
      readonly keyId: string;
      readonly privateKey: Redacted.Redacted<string>;
      /** For a Live Activity registered before its device. */
      readonly bundleId: string;
    };
  }
>()("t3code-relay/scripts/pushService/PushService/PushServiceSettings") {}

export class PushService extends Context.Service<
  PushService,
  {
    readonly notify: (
      environmentId: EnvironmentId,
      alert: AgentNotification,
    ) => Effect.Effect<void>;
    readonly registerDevice: (payload: RelayDeviceRegistrationRequest) => Effect.Effect<void>;
    readonly registerLiveActivity: (
      payload: RelayLiveActivityRegistrationRequest,
    ) => Effect.Effect<void>;
    readonly unregisterDevice: (deviceId: string) => Effect.Effect<void>;
    readonly reportPresence: (report: PushServicePresenceReport) => Effect.Effect<void>;
    readonly snapshot: Effect.Effect<RelayAgentActivitySnapshotResponse>;
    /** Records an environment's threads: all of them when `replace`, otherwise only those given. */
    readonly ingest: (input: {
      /** The configured entry that sent it; two entries may reach the same environment. */
      readonly source: string;
      readonly environmentId: EnvironmentId;
      readonly activity: ReadonlyMap<ThreadId, ThreadAgentActivity | null>;
      readonly replace: boolean;
    }) => Effect.Effect<void>;
    /** Lets notifications read from and act on an environment until the scope closes. */
    readonly connect: (
      environmentId: EnvironmentId,
      connection: EnvironmentConnection,
    ) => Effect.Effect<void, never, Scope.Scope>;
    readonly notificationImage: (imageId: string) => Effect.Effect<Uint8Array | null>;
    readonly act: (
      request: NotificationActionRequest,
    ) => Effect.Effect<void, NotificationActionError>;
    /** Drops an environment's pending confirmations when its connection is lost. */
    readonly suspend: (environmentId: EnvironmentId) => Effect.Effect<void>;
    readonly endIdleLiveActivities: Effect.Effect<void>;
  }
>()("t3code-relay/scripts/pushService/PushService") {}

const make = Effect.gen(function* () {
  const settings = yield* PushServiceSettings;
  const fs = yield* FileSystem.FileSystem;
  const apns = yield* ApnsClient.ApnsClient;
  const digest = yield* Digest.Digest;
  const random = yield* SecureRandom.SecureRandom;
  const scope = yield* Effect.scope;
  const lock = yield* Semaphore.make(1);
  const ledger = new AgentActivityLedger();
  const reportedSources = new Set<string>();
  // Two configured routes may carry the same environment's live alert.
  const seenAlertIds = new Set<string>();
  const recent = new RecentAgentNotifications();
  // Two configured routes may reach the same environment, with different rights.
  const connections = new Map<EnvironmentId, ReadonlyArray<EnvironmentConnection>>();
  const connectionTo = (environmentId: EnvironmentId) => {
    const routes = connections.get(environmentId);
    return routes?.find((route) => route.allowActions) ?? routes?.at(-1);
  };
  const readAgainAt = new Map<EnvironmentId, number>();
  const images = new Map<
    string,
    { readonly environmentId: EnvironmentId; readonly resource: AssetResource }
  >();
  const activeDesktops = new Map<string, number>();
  const desktopActive = (nowMs: number) => {
    for (const [clientId, expiresAt] of activeDesktops) {
      if (expiresAt > nowMs) return true;
      activeDesktops.delete(clientId);
    }
    return false;
  };

  const stored = yield* fs.readFileString(settings.stateFile).pipe(
    Effect.flatMap(decodePushState),
    Effect.catch((error) =>
      fs.exists(settings.stateFile).pipe(
        Effect.orElseSucceed(() => true),
        Effect.flatMap((exists) =>
          exists
            ? Effect.logWarning("push service state unreadable; starting without devices", {
                error,
              })
            : Effect.void,
        ),
        Effect.as<typeof PushState.Type>({ devices: [] }),
      ),
    ),
  );
  const actions = new Map((stored.actions ?? []).map((action) => [action.id, action]));
  const devices = new Map<string, PushDevice>();
  const bundleIdFor = (device: PushDevice) => device.bundleId ?? settings.apns.bundleId;
  const register = (device: PushDevice) => {
    // An installation can get a new local ID while APNs still routes to the same phone.
    if (device.pushToken) {
      for (const previous of devices.values()) {
        if (
          previous.deviceId !== device.deviceId &&
          previous.pushToken === device.pushToken &&
          previous.apsEnvironment === device.apsEnvironment &&
          bundleIdFor(previous) === bundleIdFor(device)
        ) {
          devices.delete(previous.deviceId);
        }
      }
    }
    devices.set(device.deviceId, device);
  };

  const write = Effect.fnUntraced(function* (saved: ReadonlyArray<PushDevice>) {
    const json = yield* encodePushState({ devices: saved, actions: [...actions.values()] });
    const temporary = `${settings.stateFile}.tmp`;
    yield* fs.writeFileString(temporary, json);
    yield* fs.rename(temporary, settings.stateFile);
  });
  const persist = Effect.suspend(() => write([...devices.values()]));
  const persistBestEffort = persist.pipe(
    Effect.catch((error) => Effect.logError("push service state write failed", { error })),
  );
  // Older files have no registration timestamps. Prefer the last ID added for each route.
  for (const device of stored.devices) register(device);
  if (devices.size !== stored.devices.length) yield* persistBestEffort;

  // A failed registration write answers 500, so the app retries instead of trusting it.
  const persistRegistration = Effect.orDie(persist);

  const credentialsFor = (device: PushDevice) => ({
    teamId: settings.apns.teamId,
    keyId: settings.apns.keyId,
    privateKey: settings.apns.privateKey,
    bundleId: bundleIdFor(device),
    environment: device.apsEnvironment satisfies RelayApnsEnvironment,
  });

  const trim = (map: Map<string, unknown>, max: number) => {
    while (map.size > max) map.delete(map.keys().next().value!);
  };
  const imageFor = Effect.fnUntraced(function* (
    environmentId: EnvironmentId,
    resource: AssetResource,
  ) {
    const id = yield* Effect.orDie(random.uuidV4());
    images.set(id, { environmentId, resource });
    trim(images, MAX_IMAGES);
    return id;
  });

  /** What the notification says, read from its environment; its short text when that fails. */
  const contentOf = Effect.fnUntraced(function* (
    delivery: Extract<ChosenDelivery, { kind: "push_notification" }>,
    nowMs: number,
  ) {
    const { notification } = delivery;
    if (notification.phase === undefined) {
      return agentAlertContent({ body: notification.body, imagePath: delivery.imagePath });
    }
    const environmentId = EnvironmentId.make(notification.environmentId);
    const threadId = ThreadId.make(notification.threadId);
    const source = ledger.activity(environmentId, threadId)?.source;
    const connection = connectionTo(environmentId);
    const done = notification.phase === "completed" || notification.phase === "failed";
    const short: NotificationContent = {
      body: statusForPhase(notification.phase),
      imagePath: null,
      target: done ? { type: "thread" } : null,
      choiceLabels: [],
    };
    if (source === undefined || connection === undefined) return short;
    if ((readAgainAt.get(environmentId) ?? 0) > nowMs) return short;
    const { phase } = notification;
    const readable =
      phase === "failed"
        ? Effect.succeedSome({ runtimeRequests: [], turnItems: [] })
        : connection
            .readThread(done ? threadId : (source.request?.threadId ?? threadId))
            .pipe(Effect.timeoutOption(CONTENT_TIMEOUT));
    return yield* readable.pipe(
      Effect.map((thread) => {
        if (Option.isNone(thread)) {
          readAgainAt.set(environmentId, nowMs + CONTENT_RETRY_MS);
          return short;
        }
        const content = notificationContent({ phase, source, thread: thread.value });
        return content ? { ...content, body: content.body || short.body } : short;
      }),
      // An answer this service cannot decode is a defect, and the ledger never publishes twice.
      Effect.catchCause((cause) =>
        Effect.logWarning("push service could not read a notification's thread", {
          error: String(Cause.squash(cause)),
        }).pipe(Effect.as(short)),
      ),
    );
  });

  const notificationRequest = Effect.fnUntraced(function* (
    delivery: Extract<ChosenDelivery, { kind: "push_notification" }>,
    content: NotificationContent,
    nowMs: number,
  ) {
    const { notification } = delivery;
    const environmentId = EnvironmentId.make(notification.environmentId);
    const threadId = ThreadId.make(notification.threadId);
    const activity = ledger.activity(environmentId, threadId);
    const connection = connectionTo(environmentId);
    let actionId: string | null = null;
    if (content.target !== null && connection?.allowActions) {
      actionId = yield* Effect.orDie(random.uuidV4());
      for (const [id, action] of actions) if (action.expiresAt <= nowMs) actions.delete(id);
      actions.set(actionId, {
        id: actionId,
        environmentId,
        threadId,
        target: content.target,
        expiresAt: nowMs + ACTION_TTL_MS,
      });
      trim(actions, MAX_ACTIONS);
      // Saved before it is sent: a button must keep working after a restart.
      yield* persistBestEffort;
    }
    return {
      token: delivery.token,
      priority: "10" as const,
      payload: richNotificationPayload({
        notification,
        content,
        timeSensitive: delivery.timeSensitive ?? false,
        actionId,
        projectTitle: activity?.source.projectTitle ?? null,
        imageId:
          content.imagePath && connection
            ? yield* imageFor(environmentId, {
                _tag: "media-file",
                threadId,
                path: content.imagePath,
              })
            : null,
        iconId:
          activity && connection
            ? yield* imageFor(environmentId, {
                _tag: "project-favicon",
                cwd: activity.source.workspaceRoot,
              })
            : null,
      }),
    };
  });

  // Untraced: every APNs call below already opens its own relay.apns.* span.
  const send = Effect.fnUntraced(
    function* (device: PushDevice, delivery: ChosenDelivery, nowMs: number) {
      const credentials = credentialsFor(device);
      const issuedAtUnixSeconds = Math.floor(nowMs / 1_000);
      const result =
        delivery.kind === "push_notification"
          ? yield* apns.sendPushNotificationRequest({
              credentials,
              issuedAtUnixSeconds,
              request: yield* notificationRequest(
                delivery,
                yield* contentOf(delivery, nowMs),
                nowMs,
              ),
            })
          : yield* apns.sendLiveActivityRequest({
              credentials,
              issuedAtUnixSeconds,
              request: apns.makeLiveActivityRequest({
                token: delivery.token,
                nowEpochSeconds: issuedAtUnixSeconds,
                nowIso: DateTime.formatIso(DateTime.makeUnsafe(nowMs)),
                alert: delivery.alert,
                ...(delivery.kind === "live_activity_update"
                  ? { event: "update" as const, state: delivery.aggregate }
                  : { event: "end" as const, state: delivery.aggregate }),
              }),
            });
      const outcome = outcomeOf(result);
      yield* Effect.logInfo("push service delivery", {
        deviceId: device.deviceId,
        kind: delivery.kind,
        status: result.status,
        reason: result.reason ?? null,
        phase: delivery.kind === "push_notification" ? delivery.notification.phase : null,
        alerted: delivery.kind === "push_notification" || delivery.alert !== null,
        activeCount: delivery.kind === "push_notification" ? null : delivery.aggregate?.activeCount,
      });
      return outcome;
    },
    Effect.catchCause((cause) =>
      Effect.logError("push service delivery failed", {
        error: String(Cause.squash(cause)),
      }).pipe(Effect.as<DeliveryOutcome>("failed")),
    ),
  );

  const deliverTo = Effect.fnUntraced(function* (
    deviceIds: ReadonlyArray<string>,
    choose: (device: PushDevice, nowMs: number) => ReadonlyArray<ChosenDelivery>,
    onDelivered?: (deviceId: string, nowMs: number) => void,
  ) {
    const nowMs = yield* Clock.currentTimeMillis;
    let changed = false;
    for (const deviceId of deviceIds) {
      const device = devices.get(deviceId);
      if (device === undefined) continue;
      let next = device;
      for (const delivery of choose(device, nowMs)) {
        const outcome = yield* send(next, delivery, nowMs);
        if (outcome === "delivered") onDelivered?.(deviceId, nowMs);
        next = applyDeliveryOutcome(next, delivery, outcome, nowMs);
      }
      if (next !== device) {
        devices.set(deviceId, next);
        changed = true;
      }
    }
    if (changed) yield* persistBestEffort;
  });

  const deliverActivity = (input: {
    readonly deviceIds: ReadonlyArray<string>;
    readonly aggregate: RelayAgentActivityAggregateState | null;
    readonly state: RelayAgentActivityState | null;
    readonly replay: boolean;
  }) =>
    deliverTo(input.deviceIds, (device, nowMs) =>
      chooseDeliveries({
        device,
        recent,
        aggregate: input.aggregate,
        state: input.state,
        nowMs,
        replay: input.replay,
        everyEnvironmentReported: reportedSources.size >= settings.environmentCount,
        desktopActive: desktopActive(nowMs),
        activity: (environmentId, threadId) => ledger.activity(environmentId, threadId),
      }),
    );

  const currentAggregate = Effect.map(Clock.currentTimeMillis, (nowMs) =>
    makeAggregateState({ activeStates: ledger.states(), terminalState: null, nowMs }),
  );

  const replay = Effect.fnUntraced(function* (deviceIds: ReadonlyArray<string>) {
    yield* deliverActivity({
      deviceIds,
      aggregate: yield* currentAggregate,
      state: null,
      replay: true,
    });
  });

  const deliverPublications = Effect.fnUntraced(function* (
    publications: ReadonlyArray<Publication>,
  ) {
    for (const publication of publications) {
      const nowMs = yield* Clock.currentTimeMillis;
      const state = publication.state;
      yield* deliverActivity({
        deviceIds: [...devices.keys()],
        aggregate: makeAggregateState({
          activeStates: ledger.states(),
          terminalState: state && isTerminalPhase(state) ? state : null,
          nowMs,
        }),
        state,
        replay: false,
      });
    }
  });

  const scheduleConfirmation = (deadline: number | null): Effect.Effect<void> =>
    deadline === null
      ? Effect.void
      : Clock.currentTimeMillis.pipe(
          Effect.flatMap((nowMs) => Effect.sleep(Math.max(0, deadline - nowMs))),
          Effect.andThen(
            lock.withPermit(
              Effect.gen(function* () {
                const result = ledger.confirm(yield* Clock.currentTimeMillis);
                yield* deliverPublications(result.publications);
                return result.nextDeadline;
              }),
            ),
          ),
          Effect.flatMap(scheduleConfirmation),
          Effect.forkIn(scope),
          Effect.asVoid,
        );

  return PushService.of({
    registerDevice: Effect.fn("PushService.registerDevice")(function* (payload) {
      if (payload.platform !== "ios") return;
      yield* lock.withPermit(
        Effect.gen(function* () {
          const existing = devices.get(payload.deviceId);
          register({
            deviceId: payload.deviceId,
            label: payload.label,
            // Like the relay, an omitted token or route keeps the one registered before.
            bundleId: payload.bundleId ?? existing?.bundleId ?? null,
            apsEnvironment: payload.apsEnvironment ?? existing?.apsEnvironment ?? "production",
            pushToken: payload.pushToken ?? existing?.pushToken ?? null,
            preferences: payload.preferences,
            liveActivity: existing?.liveActivity ?? {
              token: null,
              armedAt: null,
              lastAggregate: null,
              lastDeliveryAt: null,
            },
          });
          yield* persistRegistration;
          yield* replay([payload.deviceId]);
        }),
      );
    }),
    registerLiveActivity: Effect.fn("PushService.registerLiveActivity")(function* (payload) {
      yield* lock.withPermit(
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          const existing = devices.get(payload.deviceId);
          // Keeping the arming time on a refresh keeps the grace from swallowing an owed end.
          const armedAt =
            existing?.liveActivity.token === payload.activityPushToken
              ? (existing.liveActivity.armedAt ?? nowMs)
              : nowMs;
          devices.set(payload.deviceId, {
            ...(existing ?? {
              deviceId: payload.deviceId,
              label: payload.deviceId,
              bundleId: null,
              apsEnvironment: "production",
              pushToken: null,
              preferences: DEFAULT_PREFERENCES,
            }),
            liveActivity: {
              token: payload.activityPushToken,
              armedAt,
              lastAggregate: null,
              lastDeliveryAt: null,
            },
          });
          yield* persistRegistration;
          yield* replay([payload.deviceId]);
        }),
      );
    }),
    unregisterDevice: Effect.fn("PushService.unregisterDevice")(function* (deviceId) {
      yield* lock.withPermit(
        Effect.gen(function* () {
          // Written before it is applied, so a failed write leaves the device for the retry.
          yield* Effect.orDie(
            write([...devices.values()].filter((device) => device.deviceId !== deviceId)),
          );
          devices.delete(deviceId);
        }),
      );
    }),
    reportPresence: Effect.fn("PushService.reportPresence")(function* ({ clientId, active }) {
      const nowMs = yield* Clock.currentTimeMillis;
      yield* lock.withPermit(
        Effect.sync(() => {
          if (active) activeDesktops.set(clientId, nowMs + PRESENCE_TTL_MS);
          else activeDesktops.delete(clientId);
        }),
      );
    }),
    snapshot: Effect.map(currentAggregate, (aggregate) => ({ aggregate })).pipe(
      Effect.withSpan("PushService.snapshot"),
    ),
    notify: Effect.fn("PushService.notify")((environmentId, alert) =>
      lock.withPermit(
        Effect.gen(function* () {
          if (seenAlertIds.has(alert.id)) return;
          seenAlertIds.add(alert.id);
          if (seenAlertIds.size > 256) seenAlertIds.delete(seenAlertIds.values().next().value!);
          const nowMs = yield* Clock.currentTimeMillis;
          if (!alert.timeSensitive && desktopActive(nowMs)) return;
          const ref = { environmentId, threadId: alert.threadId };
          const notification = {
            ...ref,
            title: alert.title,
            body: alert.message,
            deepLink: buildAgentAwarenessDeepLink(ref),
          };
          yield* deliverTo(
            [...devices.keys()],
            ({ pushToken, preferences }) =>
              pushToken &&
              preferences.notificationsEnabled &&
              ((preferences.notifyOnAgentMessage ?? preferences.notifyOnCompletion) ||
                (preferences.notifyOnPinned &&
                  ledger.activity(environmentId, alert.threadId)?.pinned))
                ? [
                    {
                      kind: "push_notification",
                      token: pushToken,
                      notification,
                      imagePath: alert.imagePath,
                      timeSensitive: alert.timeSensitive,
                    },
                  ]
                : [],
            (deviceId, sentAt) => recent.remember(environmentId, alert, sentAt, deviceId),
          );
        }),
      ),
    ),
    ingest: Effect.fn("PushService.ingest")(function* (input) {
      yield* lock.withPermit(
        Effect.gen(function* () {
          const { source, ...update } = input;
          const firstReport = input.replace && !reportedSources.has(source);
          if (input.replace) reportedSources.add(source);
          const result = ledger.update({ ...update, nowMs: yield* Clock.currentTimeMillis });
          // A first snapshot publishes nothing but repaints cards from the previous run.
          if (firstReport) yield* replay([...devices.keys()]);
          yield* deliverPublications(result.publications);
          yield* scheduleConfirmation(result.nextDeadline);
        }),
      );
    }),
    connect: Effect.fn("PushService.connect")((environmentId, connection) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          readAgainAt.delete(environmentId);
          connections.set(environmentId, [...(connections.get(environmentId) ?? []), connection]);
        }),
        () =>
          Effect.sync(() => {
            const others = connections.get(environmentId)?.filter((route) => route !== connection);
            if (others?.length) connections.set(environmentId, others);
            else connections.delete(environmentId);
          }),
      ).pipe(Effect.asVoid),
    ),
    notificationImage: Effect.fn("PushService.notificationImage")(function* (imageId) {
      const image = images.get(imageId);
      const connection = image && connectionTo(image.environmentId);
      if (connection === undefined || image === undefined) return null;
      return yield* connection.readAsset(image.resource).pipe(
        Effect.timeoutOption(IMAGE_TIMEOUT),
        Effect.map(Option.getOrNull),
        Effect.catch((error) =>
          Effect.logWarning("push service could not read a notification image", {
            error: error.message,
          }).pipe(Effect.as(null)),
        ),
      );
    }),
    act: Effect.fn("PushService.act")(function* ({ actionId, action }) {
      const nowMs = yield* Clock.currentTimeMillis;
      const sent = actions.get(actionId);
      if (sent === undefined || sent.expiresAt <= nowMs) {
        return yield* new NotificationActionError({ reason: "expired" });
      }
      // The same action always makes the same command, so the phone may safely send it again.
      const key = yield* digest.digest(Digest.sha256, actionKey({ actionId, action }));
      const commandId = CommandId.make(`push-action:${Hex.encode(key)}`);
      const command = commandFor(sent, action, commandId, nowMs);
      if (command === null) return yield* new NotificationActionError({ reason: "refused" });
      const connection = connectionTo(sent.environmentId);
      if (connection === undefined || !connection.allowActions) {
        return yield* new NotificationActionError({ reason: "unreachable" });
      }
      yield* connection.dispatch(command).pipe(
        Effect.timeout(ACTION_TIMEOUT),
        Effect.tapError((error) =>
          Effect.logWarning("push service action failed", {
            action: action.type,
            error: error.message,
          }),
        ),
        Effect.mapError(
          (error) =>
            new NotificationActionError({
              reason:
                error._tag === "EnvironmentCallError" && error.refused ? "refused" : "unreachable",
            }),
        ),
      );
      yield* Effect.logInfo("push service action", {
        action: action.type,
        threadId: sent.threadId,
      });
    }),
    suspend: Effect.fn("PushService.suspend")((environmentId) =>
      lock.withPermit(Effect.sync(() => ledger.suspend(environmentId))),
    ),
    // An idle card receives no more publications to clear its expired finished rows.
    endIdleLiveActivities: lock
      .withPermit(
        Effect.gen(function* () {
          const nowMs = yield* Clock.currentTimeMillis;
          if (makeAggregateState({ activeStates: ledger.states(), terminalState: null, nowMs })) {
            return;
          }
          const idle = [...devices.values()].filter(({ liveActivity }) => {
            const lastAt = liveActivity.lastDeliveryAt ?? liveActivity.armedAt;
            return (
              liveActivity.token !== null &&
              lastAt !== null &&
              nowMs - lastAt > TERMINAL_AGENT_ACTIVITY_DISPLAY_TTL_MS
            );
          });
          if (idle.length > 0) yield* replay(idle.map((device) => device.deviceId));
        }),
      )
      .pipe(Effect.withSpan("PushService.endIdleLiveActivities")),
  });
});

export const layer = Layer.effect(PushService, make);
