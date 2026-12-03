import {
  canSnoozeUntilThread,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts/orchestrationV2";
import { CommandId, type EnvironmentId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import type { OrchestratorMcpFailure } from "@t3tools/contracts/orchestratorMcp";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as KeyedLock from "@t3tools/shared/KeyedLock";

import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import type { McpInvocationScope } from "../mcp/McpInvocationContext.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/** How often a linked environment's thread is read while a snooze waits on it; tests shorten it. */
export const LinkedTargetTiming = Context.Reference<{
  readonly interval: Duration.Duration;
  readonly firstRetry: Duration.Duration;
  readonly maxRetry: Duration.Duration;
}>("t3/orchestration-v2/SnoozeTargetReactor/LinkedTargetTiming", {
  defaultValue: () => ({
    interval: Duration.minutes(1),
    firstRetry: Duration.seconds(5),
    maxRetry: Duration.minutes(5),
  }),
});

/**
 * Wakes a thread snoozed until another thread settles. Snoozed threads are kept in memory by the
 * thread they wait for, seeded at startup from the projection, so a settle only looks up its own.
 * A thread in a linked environment sends no events here, so it is read there until it ends.
 */
export class SnoozeTargetReactor extends Context.Service<
  SnoozeTargetReactor,
  {
    readonly start: () => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/orchestration-v2/SnoozeTargetReactor") {}

const make = Effect.gen(function* () {
  const engine = yield* Orchestrator.OrchestratorV2;
  const projections = yield* ProjectionStore.ProjectionStoreV2;
  const forwarding = yield* PeerForwarding.PeerForwarding;
  const links = yield* PeerLinks.PeerLinks;
  const hereId = yield* ServerEnvironment.pipe(
    Effect.flatMap((environment) => environment.getEnvironmentId),
  );
  // Reads there go out as this environment, not as an agent or a client; reads are never fenced.
  const linkScope: McpInvocationScope = {
    environmentId: hereId,
    requestNamespace: "snooze-target",
    thread: undefined,
    client: undefined,
    capabilities: new Set(["orchestration"]),
    issuedAt: 0,
  };
  const followers = yield* Scope.Scope;
  const timing = yield* LinkedTargetTiming;
  const backedOff = (retry: Duration.Duration) =>
    Duration.min(Duration.times(retry, 2), timing.maxRetry);
  // Target thread -> snoozed thread -> its snooze's snoozedAt, which names the wake.
  const snoozedByTarget = new Map<ThreadId, Map<ThreadId, string>>();
  // Snoozes on a linked environment's thread being read there, by snoozed thread and snoozedAt.
  const following = new Set<string>();

  // True once dispatched; false after logging why it failed. A retry is a new command, so a
  // recorded rejection is not replayed; `snoozedAt` still guards against a newer snooze.
  const wake = (
    threadId: ThreadId,
    snoozedUntilThreadId: ThreadId,
    snoozedAt: string,
    attempt = 0,
  ) =>
    engine
      .dispatch({
        type: "thread.snooze.target-wake",
        commandId: CommandId.make(
          `server:snooze-target-wake:${threadId}:${snoozedAt}${attempt === 0 ? "" : `:${attempt}`}`,
        ),
        threadId,
        snoozedUntilThreadId,
        snoozedAt,
      })
      .pipe(
        Effect.as(true),
        Effect.catchCause((cause) =>
          Effect.logWarning("waking a thread snoozed until another thread failed", {
            threadId,
            snoozedUntilThreadId,
            cause,
          }).pipe(Effect.as(false)),
        ),
      );

  // Null once the snooze ended, was replaced or its thread deleted, which also stops a linked
  // target's reads.
  const currentSnooze = Effect.fn("SnoozeTargetReactor.currentSnooze")(function* (
    threadId: ThreadId,
    snoozedUntilThreadId: ThreadId,
    snoozedAt: string,
  ) {
    const snoozed = yield* projections.findThread(threadId);
    return snoozed?.snoozedUntilThreadId === snoozedUntilThreadId &&
      snoozed.deletedAt === null &&
      snoozed.snoozedAt != null &&
      DateTime.formatIso(snoozed.snoozedAt) === snoozedAt
      ? snoozed
      : null;
  });

  /**
   * "unreadable" when no retry can succeed: the link here is gone, or the linked environment
   * refuses it (revoked, expired, incompatible). Anything else may pass, so it is "unreachable".
   */
  const linkFailure = Effect.fn("SnoozeTargetReactor.linkFailure")(function* (
    environmentId: EnvironmentId,
    error: OrchestratorMcpFailure,
  ) {
    if (error.code === "thread_not_found") return "ended" as const;
    if (error.code === "capability_denied") return "unreadable" as const;
    // A link forgotten here only reads as a bad request, so it is looked up.
    const forgotten =
      error.code === "invalid_request" &&
      (yield* links.get(environmentId).pipe(
        Effect.map(Option.isNone),
        Effect.orElseSucceed(() => false),
      ));
    return forgotten ? ("unreadable" as const) : ("unreachable" as const);
  });

  const readLinked = Effect.fn("SnoozeTargetReactor.readLinked")(function* (
    environmentId: EnvironmentId,
    threadId: ThreadId,
  ) {
    return yield* forwarding
      .readThread(linkScope, environmentId, {
        threadId,
        limit: 1,
        runLimit: 1,
        maxCharsPerItem: 1,
      })
      .pipe(
        Effect.map(({ thread }) =>
          thread.settled || thread.archived ? ("ended" as const) : ("open" as const),
        ),
        Effect.catchTags({
          OrchestratorMcpFailure: (error) =>
            linkFailure(environmentId, error).pipe(
              Effect.tap((read) =>
                read === "unreadable"
                  ? Effect.logWarning("a snooze's linked thread can no longer be read; waking", {
                      threadId,
                      environmentId,
                      code: error.code,
                    })
                  : Effect.void,
              ),
            ),
        }),
      );
  });

  /**
   * Reads the linked environment's thread until it ends, then wakes. A link that can never answer
   * again (gone here, revoked or expired there) wakes too: a thread back early shows, one asleep
   * forever does not. An unreachable environment, or a wake that fails, is retried with back-off
   * for as long as it takes. An unsettle there between two reads goes unseen.
   */
  // Untraced: it lasts as long as the snooze, so a span would stay open for days.
  const followLinked = Effect.fnUntraced(function* (
    threadId: ThreadId,
    environmentId: EnvironmentId,
    snoozedUntilThreadId: ThreadId,
    snoozedAt: string,
  ) {
    let retry = timing.firstRetry;
    // Once it ended there, only the wake here is retried: it may reopen or go offline meanwhile.
    let wakes = 0;
    while (true) {
      const snoozed = yield* currentSnooze(threadId, snoozedUntilThreadId, snoozedAt).pipe(
        Effect.orElseSucceed(() => undefined),
      );
      if (snoozed === null) return;
      if (snoozed !== undefined) {
        const read = wakes > 0 ? "ended" : yield* readLinked(environmentId, snoozedUntilThreadId);
        if (read === "open") {
          retry = timing.firstRetry;
          yield* Effect.sleep(timing.interval);
          continue;
        }
        if (read !== "unreachable") {
          if (yield* wake(threadId, snoozedUntilThreadId, snoozedAt, wakes)) return;
          wakes += 1;
        }
      }
      yield* Effect.sleep(retry);
      retry = backedOff(retry);
    }
  });

  const followLinkedOnce = (
    threadId: ThreadId,
    environmentId: EnvironmentId,
    snoozedUntilThreadId: ThreadId,
    snoozedAt: string,
  ) => {
    const key = `${threadId}:${snoozedAt}`;
    if (following.has(key)) return Effect.void;
    following.add(key);
    return followLinked(threadId, environmentId, snoozedUntilThreadId, snoozedAt).pipe(
      Effect.ensuring(Effect.sync(() => following.delete(key))),
      Effect.forkIn(followers),
      Effect.asVoid,
    );
  };

  // A target that settled while the snooze was being accepted, or while the server was down,
  // wakes the snoozed thread at once.
  const track = Effect.fnUntraced(function* (
    threadId: ThreadId,
    snoozedUntilThreadId: ThreadId,
    snoozedAt: string,
  ) {
    // The startup scan can read a snooze that a live event has since replaced.
    const snoozed = yield* currentSnooze(threadId, snoozedUntilThreadId, snoozedAt);
    if (snoozed === null) return;
    const environmentId = snoozed.snoozedUntilEnvironmentId;
    if (environmentId != null && environmentId !== hereId) {
      return yield* followLinkedOnce(threadId, environmentId, snoozedUntilThreadId, snoozedAt);
    }
    const target = yield* projections.findThread(snoozedUntilThreadId);
    if (target === null || !canSnoozeUntilThread(snoozed, target)) {
      yield* wake(threadId, snoozedUntilThreadId, snoozedAt);
      return;
    }
    const forTarget = snoozedByTarget.get(snoozedUntilThreadId) ?? new Map<ThreadId, string>();
    forTarget.set(threadId, snoozedAt);
    snoozedByTarget.set(snoozedUntilThreadId, forTarget);
  });

  const release = Effect.fnUntraced(function* (targetThreadId: ThreadId) {
    const forTarget = snoozedByTarget.get(targetThreadId);
    if (forTarget === undefined) return;
    snoozedByTarget.delete(targetThreadId);
    for (const [threadId, snoozedAt] of forTarget) {
      yield* wake(threadId, targetThreadId, snoozedAt);
    }
  });

  const targetOf = (event: OrchestrationV2DomainEvent) => {
    switch (event.type) {
      case "thread.snoozed": {
        const target = event.payload.snoozedUntilThreadId;
        const snoozedAt = event.payload.snoozedAt;
        return target == null || snoozedAt == null
          ? null
          : {
              target,
              react: track(event.threadId, target, DateTime.formatIso(snoozedAt)),
            };
      }
      case "thread.settled":
      case "thread.archived":
      case "thread.deleted":
        return { target: event.threadId, react: release(event.threadId) };
      default:
        return null;
    }
  };

  const start: SnoozeTargetReactor["Service"]["start"] = Effect.fn("SnoozeTargetReactor.start")(
    function* () {
      // Reactions on one target run in order, so a release never races the track that seeds it.
      const byTarget = yield* KeyedLock.makeRunner<ThreadId>();
      yield* forkParked(
        Stream.runForEach(engine.streamDomainEvents, (event) => {
          const reaction = targetOf(event);
          return reaction === null
            ? Effect.void
            : byTarget.run(
                reaction.target,
                reaction.react.pipe(
                  Effect.catchCause((cause) =>
                    Effect.logWarning("reacting to a snooze target failed", {
                      threadId: event.threadId,
                      cause,
                    }),
                  ),
                ),
              );
        }).pipe(
          Effect.catchCause((cause) =>
            Effect.logWarning("snooze target event stream failed", { cause }),
          ),
        ),
      );
      yield* forkParked(
        projections.listSnoozedUntilThreads.pipe(
          Effect.flatMap((rows) =>
            Effect.forEach(
              rows,
              (row) =>
                byTarget.run(
                  row.targetThreadId,
                  track(row.threadId, row.targetThreadId, row.snoozedAt ?? "startup").pipe(
                    Effect.catchCause((cause) =>
                      Effect.logWarning("checking a snooze target failed", {
                        threadId: row.threadId,
                        cause,
                      }),
                    ),
                  ),
                ),
              { discard: true },
            ),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("loading threads snoozed until another thread failed", { cause }),
          ),
        ),
      );
    },
  );

  return { start } satisfies SnoozeTargetReactor["Service"];
});

export const layer = Layer.effect(SnoozeTargetReactor, make);
