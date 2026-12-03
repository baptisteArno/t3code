import type { EnvironmentId } from "@t3tools/contracts/baseSchemas";
import type { ScopedThreadRef } from "@t3tools/contracts/environment";
import { snoozeTargetOf, type SnoozeTarget } from "@t3tools/client-runtime/operations";
import { INDEFINITE_SNOOZE_UNTIL, type TimestampFormat } from "@t3tools/contracts/settings";
import { mSource, msg } from "gt-react";
import {
  pickSnoozePreset as pickSharedSnoozePreset,
  resolveSnoozePresets as resolveSharedSnoozePresets,
  snoozeWakeLabel,
  type SnoozePreset,
} from "@t3tools/client-runtime/state/thread-settled";

import type { MessageResolver } from "../i18n/messages";
import { getFormattingLocale } from "../i18n/runtime";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { serverEnvironment } from "../state/server";
import { formatShortTimestamp } from "../timestampFormat";
import { requestSnoozeTargetThread } from "./SnoozeUntilThreadDialog";
import { toastManager } from "./ui/toast";

export { snoozeWakeLabel, type SnoozePreset };

/** What a snooze menu picked: a wake time, or a thread whose settling wakes it. */
export interface SnoozeChoice extends SnoozeTarget {
  readonly snoozedUntil: string;
}

/** Asks which thread the snooze lasts until; null when the user backs out. */
export async function requestSnoozeUntilThread(
  threadRef: ScopedThreadRef,
): Promise<SnoozeChoice | null> {
  const target = await requestSnoozeTargetThread(threadRef);
  return target === null
    ? null
    : { snoozedUntil: INDEFINITE_SNOOZE_UNTIL, ...snoozeTargetOf(threadRef, target) };
}

/** The snooze menu for a thread, from its environment's presets, read when the menu opens. */
export function resolveSnoozePresets(
  now: Date,
  timestampFormat: TimestampFormat,
  environmentId: EnvironmentId,
  resolve: MessageResolver = mSource,
): ReadonlyArray<SnoozePreset> {
  return resolveSharedSnoozePresets(now, snoozeOptions(timestampFormat, environmentId), resolve);
}

/** A shown menu choice as picked; see the shared `pickSnoozePreset`. */
export function pickSnoozePreset(
  shown: ReadonlyArray<SnoozePreset>,
  id: string,
  timestampFormat: TimestampFormat,
  environmentId: EnvironmentId,
  resolve: MessageResolver = mSource,
): SnoozePreset | undefined {
  const picked = pickSharedSnoozePreset({
    shown,
    id,
    now: new Date(),
    ...snoozeOptions(timestampFormat, environmentId),
    resolve,
  });
  if (!picked) {
    toastManager.add({
      type: "warning",
      title: resolve(msg("Could not snooze thread")),
      description: resolve(msg("That snooze time has passed. Choose another time.")),
    });
  }
  return picked;
}

function snoozeOptions(timestampFormat: TimestampFormat, environmentId: EnvironmentId) {
  const locale = getFormattingLocale();
  const presets = appAtomRegistry.get(
    serverEnvironment.settingsValueAtom(environmentId),
  )?.snoozePresets;
  return {
    ...(presets ? { presets } : {}),
    formatTime: (date: Date) => formatShortTimestamp(date.toISOString(), timestampFormat, locale),
    locale,
  };
}
