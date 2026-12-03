import {
  canSnoozeUntilThread,
  CommandId,
  type OrchestrationV2DomainEvent,
  type ThreadId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";

import * as KeyedLock from "@t3tools/shared/KeyedLock";

import { forkParked } from "../serverActivation.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";

/**
 * Wakes a thread snoozed until another thread settles. Snoozed threads are kept in memory by the
 * thread they wait for, seeded at startup from the projection, so a settle only looks up its own.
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
  // Target thread -> snoozed thread -> its snooze's snoozedAt, which names the wake.
  const snoozedByTarget = new Map<ThreadId, Map<ThreadId, string>>();

  const wake = (threadId: ThreadId, snoozedUntilThreadId: ThreadId, snoozedAt: string) =>
    engine
      .dispatch({
        type: "thread.snooze.target-wake",
        commandId: CommandId.make(`server:snooze-target-wake:${threadId}:${snoozedAt}`),
        threadId,
        snoozedUntilThreadId,
        snoozedAt,
      })
      .pipe(
        Effect.asVoid,
        Effect.catchCause((cause) =>
          Effect.logWarning("waking a thread snoozed until another thread failed", {
            threadId,
            snoozedUntilThreadId,
            cause,
          }),
        ),
      );

  // A target that settled while the snooze was being accepted, or while the server was down,
  // wakes the snoozed thread at once.
  const track = Effect.fnUntraced(function* (
    threadId: ThreadId,
    snoozedUntilThreadId: ThreadId,
    snoozedAt: string,
  ) {
    const snoozed = yield* projections.findThread(threadId);
    // The startup scan can read a snooze that a live event has since replaced.
    if (
      snoozed?.snoozedUntilThreadId !== snoozedUntilThreadId ||
      snoozed.snoozedAt == null ||
      DateTime.formatIso(snoozed.snoozedAt) !== snoozedAt
    )
      return;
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
