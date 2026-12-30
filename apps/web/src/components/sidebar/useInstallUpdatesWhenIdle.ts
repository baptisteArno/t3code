import { useAtomValue } from "@effect/atom-react";
import type { ClientSettings } from "@t3tools/contracts/settings";
import { restartWouldDisturbThread } from "@t3tools/client-runtime/state/thread-inbox";
import * as Atom from "effect/reactivity/Atom";
import { useEffect, useRef } from "react";

import { isElectron } from "~/env";
import { getClientSettings, useClientSettings } from "~/hooks/useSettings";
import { useStableCallback } from "~/hooks/useStableCallback";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import { allReachableShellsLiveAtom, liveShellEnvironmentIdsAtom } from "~/state/shell";
import { environmentThreadShells } from "~/state/threads";
import { useThreadPopoutStore } from "~/threadPopoutStore";
import {
  forgetUpdateAttempt,
  readUpdateAttempts,
  recordUpdateAttempts,
  updateAttemptKey,
} from "./updateAttempts";
import type { UnattendedUpdate } from "./useUpdateEverything";

const QUIET_MS = 60_000;

const liveMachinesIdleAtom = Atom.make((get) => {
  const live = get(liveShellEnvironmentIdsAtom);
  return !get(environmentThreadShells.threadShellsAtom).some(
    (thread) => live.has(thread.environmentId) && restartWouldDisturbThread(thread),
  );
}).pipe(Atom.withLabel("live-machines-idle"));
const fleetIdleAtom = Atom.make(
  (get) => get(allReachableShellsLiveAtom) && get(liveMachinesIdleAtom),
).pipe(Atom.withLabel("fleet-idle"));
const notWatchingAtom = Atom.make(false).pipe(Atom.withLabel("fleet-idle:not-watching"));

const isEnabled = (settings: ClientSettings) => isElectron && settings.installUpdatesWhenIdle;
const appWindows = () => [
  window,
  ...useThreadPopoutStore.getState().popouts.map((popout) => popout.window),
];

/**
 * Runs `install` after a minute with no thread at work on any reachable machine and no input in
 * the app's windows. A restart held back because work started waits for the next quiet minute; a
 * failed or postponed one waits for the user or a newer release. An app update downloads in a step
 * of its own, so the run that restarts is short and knows the exact build.
 */
export function useInstallUpdatesWhenIdle({
  pendingUpdates,
  ready,
  downloadVersion,
  download,
  install,
}: {
  readonly pendingUpdates: ReadonlyArray<string>;
  readonly ready: boolean;
  /** The app release still to download, or null. */
  readonly downloadVersion: string | null;
  /** Resolves to the downloaded version, or null after a failure. */
  readonly download: () => Promise<string | null>;
  readonly install: (unattended: UnattendedUpdate) => Promise<void>;
}): void {
  const enabled = useClientSettings(isEnabled);
  const popouts = useThreadPopoutStore((state) => state.popouts);
  const pendingKey = pendingUpdates.join("\n");
  const watching = enabled && pendingKey !== "";
  const idle = useAtomValue(watching ? fleetIdleAtom : notWatchingAtom);
  const lastInputAt = useRef(0);

  // Not only while an update is pending: a run hides it from the list during its own checks.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens to window input, which React does not own
  useEffect(() => {
    if (!enabled) return;
    const noteInput = () => {
      lastInputAt.current = Date.now();
    };
    const windows = [window, ...popouts.map((popout) => popout.window)];
    for (const target of windows) {
      target.addEventListener("keydown", noteInput, true);
      target.addEventListener("pointerdown", noteInput, true);
    }
    return () => {
      for (const target of windows) {
        target.removeEventListener("keydown", noteInput, true);
        target.removeEventListener("pointerdown", noteInput, true);
      }
    };
  }, [enabled, popouts]);

  const quietIn = () => {
    // The user may be deciding on an install or a track switch.
    const asking = appWindows().some(
      ({ document }) => document.querySelector('[role="alertdialog"]') !== null,
    );
    return asking ? QUIET_MS : Math.max(0, lastInputAt.current + QUIET_MS - Date.now());
  };
  const start = useStableCallback(
    async (updates: ReadonlyArray<string>, versionToDownload: string | null) => {
      const attempted = new Set(readUpdateAttempts());
      const fresh = updates.filter((update) => !attempted.has(update));
      // Without a saved record, a build that fails to apply would restart the app again and again.
      if (fresh.length === 0 || !recordUpdateAttempts([])) return;
      if (versionToDownload !== null) {
        const update = updateAttemptKey("app", versionToDownload);
        if (!attempted.has(update)) {
          recordUpdateAttempts([update]);
          if ((await download()) !== null) forgetUpdateAttempt(update);
          return;
        }
      }
      let held = false;
      await install({
        attempted,
        mayRestart: (environmentIds) => {
          // Servers this run restarted are away, so only the ones restarting now must be live.
          const live = appAtomRegistry.get(liveShellEnvironmentIdsAtom);
          held ||=
            !isEnabled(getClientSettings()) ||
            quietIn() > 0 ||
            !environmentIds.every((environmentId) => live.has(environmentId)) ||
            !appAtomRegistry.get(liveMachinesIdleAtom);
          return !held;
        },
      });
      // Each restart records itself; this adds what a finished run left, such as a postponed one.
      if (!held) recordUpdateAttempts(fresh);
    },
  );
  const readQuietIn = useStableCallback(quietIn);

  const due = watching && ready && idle;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- runs a timer for as long as the machines stay idle
  useEffect(() => {
    if (!due) return;
    let timer: ReturnType<typeof setTimeout>;
    const wait = (ms: number) => {
      timer = setTimeout(() => {
        const left = readQuietIn();
        if (left > 0) wait(left);
        else void start(pendingKey.split("\n"), downloadVersion);
      }, ms);
    };
    wait(QUIET_MS);
    return () => clearTimeout(timer);
  }, [downloadVersion, due, pendingKey, readQuietIn, start]);
}
