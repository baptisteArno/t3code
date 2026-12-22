import type { AssetResource } from "@t3tools/contracts/assets";
import type { OrchestrationV2Command } from "@t3tools/contracts/orchestrationV2";
import type { ThreadId } from "@t3tools/contracts/baseSchemas";
import type * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type { NotificationThread } from "./notificationContent.ts";

export class EnvironmentCallError extends Schema.TaggedError<EnvironmentCallError>()(
  "EnvironmentCallError",
  {
    operation: Schema.Literals(["read-thread", "read-asset", "dispatch"]),
    /** The environment answered and refused, as opposed to not answering. */
    refused: Schema.Boolean,
    cause: Schema.Defect(),
  },
) {
  override get message(): string {
    return `The environment ${this.refused ? "refused" : "did not answer"} ${this.operation}.`;
  }
}

/** What the push service asks of an environment while its socket is up. */
export interface EnvironmentConnection {
  /** Whether its token may act on threads; without it notifications carry no buttons. */
  readonly allowActions: boolean;
  readonly readThread: (
    threadId: ThreadId,
  ) => Effect.Effect<NotificationThread, EnvironmentCallError>;
  readonly readAsset: (resource: AssetResource) => Effect.Effect<Uint8Array, EnvironmentCallError>;
  readonly dispatch: (command: OrchestrationV2Command) => Effect.Effect<void, EnvironmentCallError>;
}
