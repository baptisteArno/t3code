import { CommandId, type ThreadId } from "@t3tools/contracts/baseSchemas";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as FiberMap from "effect/FiberMap";
import * as Stream from "effect/Stream";

import { forkParked } from "../serverActivation.ts";
import { OrchestratorV2 } from "./Orchestrator.ts";
import { ProjectionStoreV2 } from "./ProjectionStore.ts";

export const startExternalWaitExpiry = Effect.fn("startExternalWaitExpiry")(function* () {
  const engine = yield* OrchestratorV2;
  const store = yield* ProjectionStoreV2;
  const timers = yield* FiberMap.make<ThreadId>();
  const schedule = Effect.fn("scheduleExternalWaitExpiry")(function* (threadId: ThreadId) {
    // Startup can race a completion. Always arm from the current row, never a stale event.
    const thread = yield* store.findThread(threadId);
    if (!thread?.externalWaits?.length || thread.deletedAt !== null) {
      return yield* FiberMap.remove(timers, threadId);
    }
    const deadline = Math.min(...thread.externalWaits.map((wait) => Date.parse(wait.until)));
    const expire = Effect.gen(function* () {
      yield* Effect.sleep(Math.max(0, deadline - (yield* Clock.currentTimeMillis)));
      yield* engine.dispatch({
        type: "thread.metadata.update",
        threadId,
        commandId: CommandId.make(`server:expire-waits:${threadId}:${deadline}`),
        expireExternalWaits: true,
      });
    });
    yield* FiberMap.run(timers, threadId, expire.pipe(Effect.ignore({ log: true })));
  });
  yield* forkParked(
    engine.streamDomainEvents.pipe(
      Stream.filter(
        (event) =>
          (event.type === "thread.metadata-updated" && event.payload.externalWaits !== undefined) ||
          ((event.type === "thread.metadata-updated" ||
            event.type === "thread.archived" ||
            event.type === "thread.settled" ||
            event.type === "thread.deleted") &&
            FiberMap.hasUnsafe(timers, event.threadId)),
      ),
      Stream.map((event) => event.threadId),
      Stream.merge(
        Stream.fromIterableEffect(
          store.listExternalWaitThreadIds.pipe(
            Effect.catch((error) =>
              Effect.logWarning("Could not restore external waits", error).pipe(Effect.as([])),
            ),
          ),
        ),
      ),
      Stream.runForEach((id) => schedule(id).pipe(Effect.ignore({ log: true }))),
    ),
  );
});
