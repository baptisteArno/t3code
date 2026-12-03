import { offersLinkedEnvironments } from "@t3tools/client-runtime/link-request";
import { snoozeTargetEnvironmentIds } from "@t3tools/client-runtime/state/thread-settled";
import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import * as AsyncResult from "effect/reactivity/AsyncResult";
import * as Atom from "effect/reactivity/Atom";

import { environmentAtomList } from "./environmentAtomList";
import { peerLinkEnvironment } from "./peerLinks";
import { environmentPresentations } from "./presentation";

const NONE: ReadonlySet<EnvironmentId> = new Set();

/** `snoozeTargetEnvironmentIds` for `environmentId`, from its config and its link names. */
export const snoozeTargetEnvironmentsAtom = Atom.family((environmentId: EnvironmentId) => {
  let previous = NONE;
  return Atom.make((get): ReadonlySet<EnvironmentId> => {
    const config = get(environmentPresentations.serverConfigsAtom).get(environmentId);
    const capabilities = config?.environment.capabilities;
    const linked =
      capabilities?.threadSnoozeUntilLinkedThread === true && offersLinkedEnvironments(config)
        ? (AsyncResult.getOrElse(
            get(peerLinkEnvironment.names({ environmentId, input: {} })),
            () => null,
          )?.links ?? [])
        : [];
    const next = snoozeTargetEnvironmentIds(
      environmentId,
      capabilities,
      linked.map((link) => link.environmentId),
    );
    // The same set keeps readers from rendering again when a reread changes nothing.
    if (next.size === previous.size && [...next].every((id) => previous.has(id))) return previous;
    previous = next;
    return next;
  }).pipe(Atom.withLabel(`snooze-targets:${environmentId}`));
});

/** The same, for every environment in a key from `environmentIdsKey`, in its order. */
export const snoozeTargetEnvironmentListAtom = environmentAtomList(
  "snooze-targets",
  snoozeTargetEnvironmentsAtom,
);
