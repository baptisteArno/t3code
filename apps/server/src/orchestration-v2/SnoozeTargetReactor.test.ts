import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  INDEFINITE_SNOOZE_UNTIL,
  OrchestratorMcpFailure,
  type OrchestratorMcpThreadReadResult,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import { CodexProviderCapabilitiesV2 } from "./Adapters/CodexAdapterV2.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as SnoozeTargetReactor from "./SnoozeTargetReactor.ts";
import * as ProviderReplayHarness from "./testkit/ProviderReplayHarness.ts";

const instanceId = ProviderInstanceId.make("codex");
const adapter = {
  instanceId,
  driver: ProviderDriverKind.make("codex"),
  getCapabilities: () => Effect.succeed(CodexProviderCapabilitiesV2),
  planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
  openSession: () => Effect.die("No provider process needed for snooze targets"),
} as ProviderAdapter.ProviderAdapterV2["Service"];
const layerDatabase = SqlitePersistence.layerMemory;
const linkedEnvironmentId = EnvironmentId.make("env:linked");
type LinkedRead = "open" | "ended" | "transient" | "final";
// What each read of a linked environment's thread answers, in order; then "open".
const linkedReads: { script: Array<LinkedRead>; count: number } = { script: [], count: 0 };
const layerTest = SnoozeTargetReactor.layer.pipe(
  Layer.provideMerge(
    Layer.mergeAll(
      layerDatabase,
      Layer.succeed(ServerEnvironment, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("env:here")),
        getDescriptor: Effect.die("unused descriptor"),
      }),
      Layer.mock(PeerForwarding.PeerForwarding)({
        readThread: () =>
          Effect.suspend(() => {
            linkedReads.count += 1;
            const next = linkedReads.script.shift() ?? "open";
            return next === "open" || next === "ended"
              ? Effect.succeed({
                  thread: { settled: next === "ended", archived: false },
                } as unknown as OrchestratorMcpThreadReadResult)
              : Effect.fail(
                  new OrchestratorMcpFailure({
                    code: next === "final" ? "capability_denied" : "orchestration_error",
                    message: next,
                  }),
                );
          }),
      }),
      Layer.mock(PeerLinks.PeerLinks)({}),
      Layer.succeed(SnoozeTargetReactor.LinkedTargetTiming, {
        interval: Duration.zero,
        firstRetry: Duration.zero,
        maxRetry: Duration.zero,
      }),
      ProjectionStore.layer.pipe(
        Layer.provide(NodeCrypto.layerDigest),
        Layer.provide(layerDatabase),
      ),
      EffectOutbox.layer.pipe(Layer.provide(layerDatabase)),
      ProviderReplayHarness.layerWithRegistry(
        { name: "snooze-target" },
        ProviderAdapterRegistry.layerFromAdapters([adapter]),
        { databaseLayer: layerDatabase, runEffectWorker: false },
      ),
    ),
  ),
);

const createThread = Effect.fn("createThread")(function* (name: string) {
  const orchestrator = yield* Orchestrator.OrchestratorV2;
  const threadId = ThreadId.make(`thread:${name}`);
  yield* orchestrator.dispatch({
    type: "thread.create",
    commandId: CommandId.make(`create-${name}`),
    threadId,
    projectId: ProjectId.make("project:snooze-target"),
    title: name,
    modelSelection: { instanceId, model: "gpt-5.1-codex" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    createdBy: "user",
    creationSource: "web",
  });
  return threadId;
});

const snoozeUntil = (
  threadId: ThreadId,
  snoozedUntilThreadId: ThreadId,
  name: string,
  snoozedUntil = INDEFINITE_SNOOZE_UNTIL,
  snoozedUntilEnvironmentId?: EnvironmentId,
) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.dispatch({
      type: "thread.snooze",
      commandId: CommandId.make(`snooze-${name}`),
      threadId,
      snoozedUntil,
      snoozedUntilThreadId,
      ...(snoozedUntilEnvironmentId === undefined ? {} : { snoozedUntilEnvironmentId }),
    }),
  );

// The wake is the waiting thread's next snooze event that no longer names a target.
const awaitWake = (threadId: ThreadId) =>
  Effect.flatMap(Orchestrator.OrchestratorV2, (orchestrator) =>
    orchestrator.streamDomainEvents.pipe(
      Stream.filter(
        (event) =>
          event.type === "thread.snoozed" &&
          event.threadId === threadId &&
          event.payload.snoozedUntilThreadId == null,
      ),
      Stream.runHead,
      Effect.forkChild({ startImmediately: true }),
    ),
  );

it.effect.each(["thread.settle", "thread.archive"] as const)(
  "a thread snoozed until another wakes when that one settles (%s)",
  (type) =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      yield* (yield* SnoozeTargetReactor.SnoozeTargetReactor).start();
      const waiting = yield* createThread("waiting");
      const target = yield* createThread("target");
      yield* snoozeUntil(waiting, target, "waiting");
      const snoozed = yield* projections.getThread(waiting);
      assert.strictEqual(snoozed.snoozedUntilThreadId, target);

      const woke = yield* awaitWake(waiting);
      yield* TestClock.adjust("1 minute");
      yield* orchestrator.dispatch({
        type,
        commandId: CommandId.make("end-target"),
        threadId: target,
      });
      yield* Fiber.join(woke);

      const awake = yield* projections.getThread(waiting);
      assert.strictEqual(awake.snoozedUntilThreadId, null);
      assert.deepEqual(awake.snoozedAt, snoozed.snoozedAt);
      // An expired timed snooze: clients show it as woken, and settlement counts from here.
      assert.deepEqual(awake.snoozedUntil, (yield* projections.getThread(target)).updatedAt);
    }).pipe(Effect.provide(layerTest)),
);

it.effect(
  "a target that settled while the server was down wakes its snoozed thread at startup",
  () =>
    Effect.gen(function* () {
      const orchestrator = yield* Orchestrator.OrchestratorV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const waiting = yield* createThread("startup-waiting");
      const target = yield* createThread("startup-target");
      yield* snoozeUntil(waiting, target, "startup-waiting");
      yield* orchestrator.dispatch({
        type: "thread.settle",
        commandId: CommandId.make("settle-startup-target"),
        threadId: target,
      });

      const woke = yield* awaitWake(waiting);
      yield* (yield* SnoozeTargetReactor.SnoozeTargetReactor).start();
      yield* Fiber.join(woke);
      assert.strictEqual((yield* projections.getThread(waiting)).snoozedUntilThreadId, null);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a wake for a snooze that was replaced changes nothing", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const projections = yield* ProjectionStore.ProjectionStoreV2;
    const waiting = yield* createThread("moved-waiting");
    const target = yield* createThread("moved-target");
    const other = yield* createThread("moved-other");
    yield* snoozeUntil(waiting, target, "moved-first");
    const first = yield* projections.getThread(waiting);
    yield* TestClock.adjust("1 minute");
    yield* snoozeUntil(waiting, other, "moved-second");
    yield* TestClock.adjust("1 minute");
    yield* snoozeUntil(waiting, target, "moved-third");
    const before = yield* projections.getThread(waiting);
    // Names the first snooze: same target as the current one, but an earlier snoozedAt.
    yield* orchestrator.dispatch({
      type: "thread.snooze.target-wake",
      commandId: CommandId.make("stale-wake"),
      threadId: waiting,
      snoozedUntilThreadId: target,
      snoozedAt: DateTime.formatIso(first.snoozedAt!),
    });
    assert.deepEqual(yield* projections.getThread(waiting), before);

    yield* orchestrator.dispatch({
      type: "thread.unsnooze",
      commandId: CommandId.make("wake-by-hand"),
      threadId: waiting,
      reason: "user",
    });
    const awake = yield* projections.getThread(waiting);
    assert.strictEqual(awake.snoozedUntil, null);
    assert.strictEqual(awake.snoozedUntilThreadId, null);
  }).pipe(Effect.provide(layerTest)),
);

it.effect("a snooze refuses a target it could never be until", () =>
  Effect.gen(function* () {
    const orchestrator = yield* Orchestrator.OrchestratorV2;
    const waiting = yield* createThread("refused-waiting");
    const settled = yield* createThread("refused-settled");
    yield* orchestrator.dispatch({
      type: "thread.settle",
      commandId: CommandId.make("settle-refused-target"),
      threadId: settled,
    });
    const open = yield* createThread("refused-open");
    for (const [name, target, snoozedUntil] of [
      ["itself", waiting, INDEFINITE_SNOOZE_UNTIL],
      ["settled", settled, INDEFINITE_SNOOZE_UNTIL],
      ["missing", ThreadId.make("thread:missing"), INDEFINITE_SNOOZE_UNTIL],
      ["timed", open, "2099-01-01T00:00:00.000Z"],
    ] as const) {
      const exit = yield* Effect.exit(
        snoozeUntil(waiting, target, `refused-${name}`, snoozedUntil),
      );
      assert.ok(Exit.isFailure(exit), name);
    }
  }).pipe(Effect.provide(layerTest)),
);

it.effect.each([
  { name: "settles there", script: ["open", "ended"] },
  { name: "is unreachable for a while, then settles", script: ["transient", "transient", "ended"] },
  { name: "can no longer be read through the link", script: ["open", "final"] },
] as const)(
  "a thread snoozed until a linked environment's thread wakes once it $name",
  ({ script }) =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      linkedReads.script = [...script];
      linkedReads.count = 0;
      yield* (yield* SnoozeTargetReactor.SnoozeTargetReactor).start();
      const waiting = yield* createThread("linked-waiting");
      const remote = ThreadId.make("thread:on-linked-environment");

      const woke = yield* awaitWake(waiting);
      yield* snoozeUntil(waiting, remote, "linked", INDEFINITE_SNOOZE_UNTIL, linkedEnvironmentId);
      yield* Fiber.join(woke);

      assert.strictEqual(linkedReads.count, script.length);
      const awake = yield* projections.getThread(waiting);
      assert.strictEqual(awake.snoozedUntilThreadId, null);
      assert.strictEqual(awake.snoozedUntilEnvironmentId, null);
    }).pipe(Effect.provide(layerTest)),
);

it.effect("a snooze on a linked environment's thread is read again after a restart", () =>
  Effect.gen(function* () {
    linkedReads.script = ["ended"];
    linkedReads.count = 0;
    const waiting = yield* createThread("linked-startup-waiting");
    const remote = ThreadId.make("thread:on-linked-environment");
    yield* snoozeUntil(
      waiting,
      remote,
      "linked-startup",
      INDEFINITE_SNOOZE_UNTIL,
      linkedEnvironmentId,
    );

    const woke = yield* awaitWake(waiting);
    yield* (yield* SnoozeTargetReactor.SnoozeTargetReactor).start();
    yield* Fiber.join(woke);
    assert.strictEqual(linkedReads.count, 1);
  }).pipe(Effect.provide(layerTest)),
);
